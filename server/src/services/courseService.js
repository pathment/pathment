const crypto = require('crypto');
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const AppError = require('../utils/errors/AppError');
const { NotFoundError, ForbiddenError, ValidationError } = require('../utils/errors/errorTypes');
const logger = require('../utils/logger');
const organizationService = require('./organizationService');
const externalAppService = require('./externalAppService');
const authzService = require('./authzService');
const buildmentClient = require('./buildmentClient');
const { resolveMenteeClanId } = require('./menteeClanScope');
const { PERMISSIONS } = require('../config/permissions');
const { moduleKeyOf, isScoped, scopedProgress, shareRefusal, scopeFromKeys } = require('./courseModuleScope');

const { BuildmentError } = buildmentClient;

/**
 * courseService - external courses (Buildment) as Pathment tasks.
 *
 * A course is assigned like a quiz or interview: an `assigned_task` of type
 * 'course' plus a 1:1 CourseEnrollment. The split of responsibility is strict:
 *
 *   Pathment  owns the task, its deadline, points and who assigned it.
 *   Buildment owns the course, the seat, the learner's account and progress.
 *
 * So assigning ENROLLS (never creates a Buildment login — the learner signs up
 * there with the same email), progress is only ever READ, and unassigning
 * CANCELS to release the seat. The assigned task's id is Buildment's
 * `external_assignment_id`, which is what makes retries idempotent.
 *
 * The assign drawer does this in two steps: it ENROLLS first (enrollLearners,
 * under an id minted here) and only then assigns, and the task is created with
 * that same id — so the invariant above holds either way. An enrollment that
 * never becomes a task is given back with releaseEnrollments.
 */

const PROVIDER = 'buildment';
const COURSES_TTL_MS = 60 * 1000;      // course list cache, per workspace
const SYNC_FRESH_MS = 60 * 1000;       // a snapshot younger than this is served as-is
const SYNC_MIN_GAP_MS = 10 * 1000;     // floor between provider reads even on "refresh"
const OPEN_LIFECYCLES = ['PENDING_ACCOUNT', 'PAYMENT_REQUIRED', 'ACTIVE'];
const LIFECYCLES = [...OPEN_LIFECYCLES, 'COMPLETED', 'CANCELLED', 'EXPIRED'];
const LIVE_LIFECYCLES = [...OPEN_LIFECYCLES, 'COMPLETED']; // the learner still holds the seat
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const coursesCache = new Map(); // organizationId → { at, courses }

const toCourse = (c) => ({
  courseId: c.course_id,
  courseSlug: c.course_slug || null,
  title: c.title,
  description: c.description || null,
  price: Number(c.price) || 0, // integer cents
  currency: c.currency || 'USD',
  pricingType: c.pricing_type || 'FREE',
  expiresAt: c.expires_at || null,
  availableSeats: Number.isFinite(Number(c.available_enrollment_count)) ? Number(c.available_enrollment_count) : null,
  // What this workspace actually pays: a paid course can be free for it.
  freeForOrganization: c.free_for_organization === true,
  // Edorax's list carries no cover today. Any of these, once it does, is shown;
  // until then the picker draws one from the title.
  coverUrl: c.cover_image_url || c.cover_url || c.thumbnail_url || c.image_url || null,
});

/** Edorax down, slow or erroring (not a refusal): say so, and that nothing happened. */
const isUnreachable = (error) => error instanceof BuildmentError && (error.upstreamStatus === 0 || error.upstreamStatus >= 500);
const unreachable = () => new AppError(
  "Edorax can't be reached right now, so nothing was assigned. Try again in a few minutes.", 503, 'COURSES_UNAVAILABLE',
);

const enrollmentShape = (row, task, extra = {}) => ({
  taskId: row.assignedTaskId,
  taskStatus: task?.status || null,
  provider: row.provider,
  courseId: row.courseId,
  courseTitle: row.courseTitle,
  learnerEmail: row.learnerEmail,
  lifecycle: row.lifecycle,
  progressStatus: row.progressStatus || 'NOT_STARTED',
  overallProgress: row.overallProgress || 0,
  completedLessons: row.completedLessons,
  totalLessons: row.totalLessons,
  currentChapter: row.currentChapter || null,
  // Null = the whole course. Otherwise the modules this task covers, and how far each is.
  moduleScope: isScoped(row.moduleScope) ? row.moduleScope : null,
  moduleProgress: Array.isArray(row.moduleProgress) ? row.moduleProgress : null,
  isOptional: task?.isOptional === true,
  lastSyncedAt: row.lastSyncedAt,
  appUrl: null,
  courseUrl: null,
  ...extra,
});

/** Buildment's enroll refusals, in words a mentor can act on. */
function enrollError(error) {
  if (!(error instanceof BuildmentError)) return error;
  const { upstreamStatus: status, upstreamCode: code } = error;
  if (code === 'CAPACITY') return new AppError('No seats are left for this course on Edorax.', 409, 'COURSE_CAPACITY');
  if (code === 'EXPIRED') return new AppError('Your workspace\'s access to this course has expired on Edorax.', 409, 'COURSE_EXPIRED');
  if (code === 'NOT_ALLOWED') return new AppError('Enrollment in this course is currently switched off for your workspace on Edorax.', 409, 'COURSE_NOT_ALLOWED');
  if (code === 'NOT_ALLOCATED' || status === 404) return new AppError('This course is not available to your workspace on Edorax.', 409, 'COURSE_NOT_AVAILABLE');
  if (status === 409) return new AppError('This learner is already enrolled in this course through a different organization.', 409, 'COURSE_ENROLLED_ELSEWHERE');
  if (status === 400) return new ValidationError('Edorax rejected the enrollment — check the mentee\'s email address.');
  return error;
}

class CourseService {
  // ── connection ──────────────────────────────────────────────────────────
  async _connection({ required = true } = {}) {
    const organizationId = await organizationService.currentId();
    const connection = await externalAppService.getConnection(organizationId, PROVIDER);
    if (!connection && required) {
      throw new AppError('Edorax is not connected for this workspace.', 409, 'COURSES_NOT_CONNECTED');
    }
    return connection ? { ...connection, organizationId } : null;
  }

  /**
   * Run a provider call; if Buildment rejects the stored keys, flag the
   * connection so the Courses surfaces disappear until an admin reconnects.
   */
  async _call(connection, operation) {
    try {
      return await operation(connection.credentials);
    } catch (error) {
      if (error instanceof BuildmentError && error.upstreamStatus === 401) {
        await externalAppService.markRejected(connection.row);
        coursesCache.delete(connection.organizationId);
        throw new AppError('Edorax rejected this workspace\'s keys. An admin needs to reconnect Edorax in Settings → Apps.', 409, 'COURSES_NOT_CONNECTED');
      }
      throw error;
    }
  }

  /**
   * Where a learner opens Edorax. The workspace's connection carries it, but a
   * learner needs the way in even while an admin sorts out rejected keys, so
   * fall back to the platform's Edorax app rather than showing no link at all.
   */
  async appUrl() {
    const connection = await this._connection({ required: false }).catch(() => null);
    if (connection) return buildmentClient.appUrl(connection.endpoint);
    const app = await models.ExternalApp.findOne({
      where: { integrationKey: PROVIDER, isActive: true }, attributes: ['backendUrl', 'frontendUrl'],
    }).catch(() => null);
    return buildmentClient.appUrl(app);
  }

  /**
   * The course itself on Edorax (`/courses/<slug>`), not Edorax's home page.
   * A pool's work item stores the slug; a clan task finds it in the workspace's
   * (cached) course list. With no slug, the home page is still better than no
   * link.
   */
  async courseUrl(courseId, { slug = null, appUrl } = {}) {
    const base = appUrl === undefined ? await this.appUrl() : appUrl;
    if (!base) return null;
    let courseSlug = slug;
    if (!courseSlug && courseId) {
      const courses = await this.listCourses().catch(() => []);
      courseSlug = courses.find((c) => c.courseId === courseId)?.courseSlug || null;
    }
    return courseSlug ? `${base}/courses/${encodeURIComponent(courseSlug)}` : base;
  }

  /** Drives whether the client shows any course UI at all. */
  async status() {
    const connection = await this._connection({ required: false });
    return {
      connected: Boolean(connection),
      provider: PROVIDER,
      organizationName: connection?.metadata?.organizationName || null,
      appUrl: buildmentClient.appUrl(connection?.endpoint),
    };
  }

  // ── catalog ─────────────────────────────────────────────────────────────
  async listCourses({ fresh = false } = {}) {
    const connection = await this._connection();
    const cached = coursesCache.get(connection.organizationId);
    if (!fresh && cached && Date.now() - cached.at < COURSES_TTL_MS) return cached.courses;
    const courses = (await this._call(connection, (c) => buildmentClient.listCourses(c))).map(toCourse);
    coursesCache.set(connection.organizationId, { at: Date.now(), courses });
    return courses;
  }

  /**
   * A course's modules, for choosing which part a task covers. `available`
   * is false when Edorax has no module list for it (an older Edorax, or a
   * course whose modules carry no keys yet): the whole course is then the
   * only choice, which is exactly how course tasks worked before.
   */
  async outline(courseId) {
    const connection = await this._connection();
    let payload;
    try {
      payload = await this._orNull(() => this._call(connection, (c) => buildmentClient.getOutline(c, courseId)));
    } catch (error) {
      throw isUnreachable(error) ? new AppError("Edorax can't be reached right now. Try again in a few minutes.", 503, 'COURSES_UNAVAILABLE') : error;
    }
    const modules = (Array.isArray(payload?.modules) ? payload.modules : [])
      .map((m) => ({
        key: moduleKeyOf(m),
        title: String(m?.title || ''),
        order: Number(m?.order) || 0,
        chapterCount: Array.isArray(m?.chapters) ? m.chapters.length : 0,
      }))
      .sort((a, b) => a.order - b.order);
    const keyed = modules.filter((m) => m.key);
    return {
      courseId,
      available: keyed.length > 0,
      // MODULE: learners can take modules in any order. COURSE: each chapter waits for the one before it.
      lockScope: payload?.lock_scope === 'MODULE' ? 'MODULE' : 'COURSE',
      modules,
    };
  }

  /**
   * The module keys a mentor picked → the stored scope [{ key, title }], checked
   * against the course's own list. Empty or absent = the whole course (null).
   */
  async resolveScope(courseId, moduleKeys) {
    const picked = (Array.isArray(moduleKeys) ? moduleKeys : []).filter((k) => String(k || '').trim());
    // The whole course needs no module list: never ask Edorax for one.
    if (!picked.length) return null;
    const { scope, error } = scopeFromKeys(picked, await this.outline(courseId));
    if (error) throw new ValidationError(error);
    return scope;
  }

  // ── assign = enroll ─────────────────────────────────────────────────────
  /**
   * Resolve a course BEFORE any task rows exist, so a course the workspace may
   * not assign fails fast. Only ids from Buildment's own list are accepted.
   */
  async prepare(courseId, { checkSeats = true } = {}) {
    if (!courseId) throw new ValidationError('A course task needs a course');
    const connection = await this._connection();
    let courses;
    try {
      courses = await this.listCourses({ fresh: true });
    } catch (error) {
      throw isUnreachable(error) ? unreachable() : error;
    }
    const course = courses.find((c) => c.courseId === courseId);
    if (!course) throw new ValidationError('That course is not available to your workspace on Edorax');
    if (checkSeats && course.availableSeats !== null && course.availableSeats <= 0) {
      throw new AppError('No seats are left for this course on Edorax.', 409, 'COURSE_CAPACITY');
    }
    return { connection, course };
  }

  /** A 404 from Buildment is an answer ("no such enrollment"), not a failure. */
  async _orNull(run) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BuildmentError && error.upstreamStatus === 404) return null;
      throw error;
    }
  }

  async _learnerEmail(menteeId) {
    const mentee = await models.User.findByPk(menteeId, { attributes: ['id', 'email'] });
    if (!mentee?.email) throw new ValidationError('This mentee has no email address to enroll with');
    return mentee.email.trim().toLowerCase();
  }

  /** Same gate as assigning a task: task.assign on the mentee's clan. */
  async _assertCanAssign(user, menteeId, requestedClanId) {
    const clanId = await resolveMenteeClanId(menteeId, requestedClanId, { actorId: user.id });
    if (!clanId) throw new ValidationError('Mentee has no clan membership');
    if (!await authzService.can(user, PERMISSIONS.TASK_ASSIGN, await authzService.scopeOfClan(clanId))) {
      throw new ForbiddenError('You cannot assign work in this clan');
    }
  }

  // ── enroll first, assign second ─────────────────────────────────────────
  /**
   * Enroll mentees in a course WITHOUT creating tasks, so the mentor sees the
   * provider's answer before assigning. Each success returns the assignment id
   * the task must then be created with. Per-mentee failures do not stop the rest.
   */
  async enrollLearners(courseId, menteeIds, user, requestedClanId = null) {
    const prepared = await this.prepare(courseId, { checkSeats: false });
    const results = [];
    for (const menteeId of menteeIds) {
      try {
        await this._assertCanAssign(user, menteeId, requestedClanId);
        results.push({ menteeId, ok: true, ...(await this._enrollLearner(prepared, menteeId, user.id)) });
      } catch (error) {
        if (!error.isOperational) logger.error('Course enrollment failed', { menteeId, message: error.message });
        results.push({ menteeId, ok: false, error: error.isOperational ? error.message : 'Could not enroll on Edorax', code: error.code || null });
      }
    }
    coursesCache.delete(prepared.connection.organizationId); // seats were just taken
    return { results, enrolled: results.filter((r) => r.ok).length };
  }

  async _enrollLearner({ connection, course }, menteeId, mentorId) {
    const learnerEmail = await this._learnerEmail(menteeId);

    // An earlier "Enroll" that was never assigned still holds its seat: reuse
    // that enrollment rather than asking for a second one.
    let assignmentId = crypto.randomUUID();
    const existing = await this._orNull(() => this._call(connection, (c) => buildmentClient.findEnrollment(c, { courseId: course.courseId, learnerEmail })));
    const existingId = existing && LIVE_LIFECYCLES.includes(existing.lifecycle) ? existing.external_assignment_id : null;
    if (UUID.test(existingId || '')) {
      if (await models.AssignedTask.findByPk(existingId, { attributes: ['id'] })) {
        throw new AppError('This mentee already has this course assigned as a task.', 409, 'COURSE_ALREADY_ASSIGNED');
      }
      assignmentId = existingId;
    }

    let result;
    try {
      result = await this._call(connection, (c) => buildmentClient.enroll(c, {
        studentEmail: learnerEmail, courseId: course.courseId, externalAssignmentId: assignmentId, mentorId,
      }));
    } catch (error) {
      throw enrollError(error);
    }
    return {
      assignmentId,
      lifecycle: LIFECYCLES.includes(result.lifecycle) ? result.lifecycle : 'PENDING_ACCOUNT',
      learnerEmail,
    };
  }

  // ── one seat, several tasks ───────────────────────────────────────────────
  /**
   * This mentee's live course tasks on one course (not cancelled, seat not
   * released). Read from the task side, which is workspace-scoped, so another
   * workspace's rows for the same course can never be counted.
   */
  async liveTasksOnCourse(menteeId, courseId, { exceptTaskId = null } = {}) {
    if (!menteeId || !courseId) return [];
    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { menteeId, status: { [Op.ne]: 'cancelled' }, ...(exceptTaskId ? { id: { [Op.ne]: exceptTaskId } } : {}) },
      attributes: ['id'],
    });
    if (!tasks.length) return [];
    return models.CourseEnrollment.findAll({
      where: { assignedTaskId: { [Op.in]: tasks.map((t) => t.id) }, courseId, lifecycle: { [Op.ne]: 'CANCELLED' } },
    });
  }

  /**
   * May a new task on this course share the mentee's existing seat? Parts of
   * one course can be split across tasks (week 5, week 6, optional extras),
   * but never overlap, and a whole-course task stands alone, so no module is
   * ever counted, or completed, twice.
   */
  assertShareable(live, moduleScope) {
    const refusal = shareRefusal(live, moduleScope);
    if (refusal) throw refusal;
  }

  // ── one action: enroll first, then the task ───────────────────────────────
  /**
   * Take the seat for one mentee BEFORE any task exists. Nothing in Pathment
   * changes if Edorax refuses or cannot be reached. Reuses a seat an earlier,
   * failed attempt left behind (Edorax's enroll is idempotent on the id).
   *
   * A mentee who already holds a seat through another task on this course
   * shares it: no Edorax call, no second seat, `shared: true`, and the new
   * task gets an id of its own. Edorax reads progress by course and learner,
   * so every task on the seat sees the same report.
   */
  async enrollAhead(courseId, menteeId, mentorId, { moduleScope = null } = {}) {
    const live = await this.liveTasksOnCourse(menteeId, courseId);
    if (live.length) {
      this.assertShareable(live, moduleScope);
      const { course } = await this.prepare(courseId, { checkSeats: false });
      return { courseId: course.courseId, assignmentId: crypto.randomUUID(), learnerEmail: live[0].learnerEmail, shared: true };
    }
    const prepared = await this.prepare(courseId);
    let seat;
    try {
      seat = await this._enrollLearner(prepared, menteeId, mentorId);
    } catch (error) {
      throw isUnreachable(error) ? unreachable() : error;
    }
    coursesCache.delete(prepared.connection.organizationId);
    return { courseId: prepared.course.courseId, assignmentId: seat.assignmentId, learnerEmail: seat.learnerEmail };
  }

  /** Give back a seat taken by enrollAhead whose task could not be created. A shared seat was never taken. */
  async releaseAhead({ courseId, assignmentId, learnerEmail, shared = false }) {
    if (shared) return;
    const connection = await this._connection();
    await this._orNull(() => this._cancelUpstream(connection, { courseId, learnerEmail, assignedTaskId: assignmentId }));
    coursesCache.delete(connection.organizationId);
  }

  /** The task failed after the seat was taken: one message that says what state things are in. */
  assignFailed(error, released, { shared = false } = {}) {
    const reason = error && error.isOperational ? String(error.message || '').replace(/[.\s]+$/, '') : 'The task could not be created';
    const outcome = shared
      ? 'Nothing was assigned, and the mentee\'s existing Edorax seat is unchanged.'
      : released
        ? 'Nothing was assigned, and the Edorax seat was given back.'
        : 'Nothing was assigned. The Edorax seat may still be held; assigning again will reuse it.';
    const status = error && error.statusCode && error.statusCode < 500 ? error.statusCode : 502;
    return new AppError(`${reason}. ${outcome}`, status, (error && error.code) || 'COURSE_ASSIGN_FAILED');
  }

  /**
   * Assigning a course the mentee was already enrolled in: confirm that
   * enrollment with Buildment (right course, right learner, seat still held)
   * instead of creating one. The task is then created with `assignmentId` as its id.
   */
  async prepareEnrolled(courseId, assignmentId, menteeId, { moduleScope = null } = {}) {
    const { connection, course } = await this.prepare(courseId, { checkSeats: false });
    const notEnrolled = () => new AppError('This mentee is not enrolled in the course on Edorax yet — enroll them first.', 409, 'COURSE_NOT_ENROLLED');
    if (!UUID.test(assignmentId || '')) throw notEnrolled();
    if (await models.AssignedTask.findByPk(assignmentId, { attributes: ['id'] })) {
      throw new AppError('This mentee already has this course assigned as a task.', 409, 'COURSE_ALREADY_ASSIGNED');
    }
    // Another part of a course the mentee already holds a seat on: the seat is
    // the one their other task recorded, so there is nothing to ask Edorax.
    const live = await this.liveTasksOnCourse(menteeId, course.courseId);
    if (live.length) {
      this.assertShareable(live, moduleScope);
      const holder = live[0];
      return {
        connection,
        course,
        moduleScope,
        enrolled: { assignmentId, learnerEmail: holder.learnerEmail, externalEnrollmentId: holder.externalEnrollmentId, lifecycle: holder.lifecycle },
      };
    }
    const learnerEmail = await this._learnerEmail(menteeId);
    const enrollment = await this._orNull(() => this._call(connection, (c) => buildmentClient.getEnrollment(c, assignmentId)))
      .catch((error) => { throw isUnreachable(error) ? unreachable() : error; });
    if (!enrollment
      || enrollment.course_id !== course.courseId
      || String(enrollment.learner_email || '').toLowerCase() !== learnerEmail
      || !LIVE_LIFECYCLES.includes(enrollment.lifecycle)) {
      throw notEnrolled();
    }
    return {
      connection,
      course,
      moduleScope,
      enrolled: { assignmentId, learnerEmail, externalEnrollmentId: enrollment.enrollment_id || null, lifecycle: enrollment.lifecycle },
    };
  }

  /** Give back seats "Enroll" took that never became a task. Never touches a task's enrollment. */
  async releaseEnrollments(courseId, enrollments, user, requestedClanId = null) {
    const connection = await this._connection();
    const results = [];
    for (const { menteeId, assignmentId } of enrollments) {
      try {
        await this._assertCanAssign(user, menteeId, requestedClanId);
        if (await models.AssignedTask.findByPk(assignmentId, { attributes: ['id'] })) {
          throw new ValidationError('This enrollment belongs to a task — cancel the task instead');
        }
        const learnerEmail = await this._learnerEmail(menteeId);
        await this._orNull(() => this._cancelUpstream(connection, { courseId, learnerEmail, assignedTaskId: assignmentId }));
        results.push({ menteeId, ok: true });
      } catch (error) {
        if (!error.isOperational) logger.error('Course enrollment release failed', { menteeId, message: error.message });
        results.push({ menteeId, ok: false, error: error.isOperational ? error.message : 'Could not cancel the Edorax enrollment' });
      }
    }
    coursesCache.delete(connection.organizationId);
    return { results, released: results.filter((r) => r.ok).length };
  }

  _record(assignedTask, course, { learnerEmail, externalEnrollmentId, lifecycle }, moduleScope = null) {
    const scoped = isScoped(moduleScope);
    return models.CourseEnrollment.create({
      assignedTaskId: assignedTask.id,
      provider: PROVIDER,
      courseId: course.courseId,
      courseSlug: course.courseSlug,
      courseTitle: course.title,
      learnerEmail,
      externalEnrollmentId: externalEnrollmentId || null,
      lifecycle: LIFECYCLES.includes(lifecycle) ? lifecycle : 'PENDING_ACCOUNT',
      moduleScope: scoped ? moduleScope : null,
      // A part of a course the learner may already be into: read it on first view, not in a minute.
      lastSyncedAt: scoped ? null : new Date(),
    });
  }

  /**
   * Enroll the task's mentee and record the enrollment. Throws → caller removes
   * the task. When the mentee was enrolled ahead of the task (`enrolled`), only
   * the record is written and a failure leaves that enrollment for a retry.
   */
  async enrollForTask(assignedTask, { connection, course, enrolled = null, moduleScope = null }) {
    if (enrolled) return this._record(assignedTask, course, enrolled, moduleScope);
    const learnerEmail = await this._learnerEmail(assignedTask.menteeId);

    let result;
    try {
      result = await this._call(connection, (c) => buildmentClient.enroll(c, {
        studentEmail: learnerEmail,
        courseId: course.courseId,
        externalAssignmentId: assignedTask.id,
        mentorId: assignedTask.mentorId,
      }));
    } catch (error) {
      if (isUnreachable(error)) {
        // A timeout or 5xx may still have taken the seat. The task is about to
        // be removed, so give back anything Edorax kept under its id.
        await this._orNull(() => this._cancelUpstream(connection, { courseId: course.courseId, learnerEmail, assignedTaskId: assignedTask.id }))
          .catch((cancelError) => logger.warn('Course enrollment cleanup after an unreachable Edorax failed', { taskId: assignedTask.id, message: cancelError.message }));
        throw unreachable();
      }
      throw enrollError(error);
    }
    coursesCache.delete(connection.organizationId); // a seat was just taken

    try {
      return await this._record(assignedTask, course, {
        learnerEmail, externalEnrollmentId: result.enrollment_id, lifecycle: result.lifecycle,
      }, moduleScope);
    } catch (error) {
      // The seat is taken on Buildment but we could not record it: give it back.
      await this._cancelUpstream(connection, { courseId: course.courseId, learnerEmail, assignedTaskId: assignedTask.id })
        .catch((cancelError) => logger.error('Course enrollment rollback failed', { taskId: assignedTask.id, message: cancelError.message }));
      throw error;
    }
  }

  // ── read + sync ─────────────────────────────────────────────────────────
  async getForTask(taskId, user, { refresh = false } = {}) {
    // Scoped in explicitly: pool work is hidden by default, and a candidate's
    // own course task must be readable by them — otherwise the course they
    // were set is work they cannot open. Pool work answers to the pool, so it
    // is the candidate themselves or a pool reviewer, never a clan mentor.
    const task = await models.AssignedTask.scope('withPoolWork').findByPk(taskId);
    if (!task) throw new NotFoundError('Task not found');
    const isOwner = Boolean(task.menteeId) && task.menteeId === user.id;
    const allowed = task.poolMemberId
      ? isOwner || await authzService.canActOnTask(user.id, task, PERMISSIONS.POOL_REVIEW)
      : await authzService.canViewMentee(user, task.menteeId);
    if (!allowed) {
      throw new ForbiddenError('You do not have access to this task');
    }
    const row = await models.CourseEnrollment.findOne({ where: { assignedTaskId: task.id } });
    if (!row) throw new NotFoundError('This task has no course enrollment');

    const age = row.lastSyncedAt ? Date.now() - new Date(row.lastSyncedAt).getTime() : Infinity;
    let syncError = null;
    if (age > (refresh ? SYNC_MIN_GAP_MS : SYNC_FRESH_MS)) {
      try {
        await this.sync(row, task);
      } catch (error) {
        // Serve the last snapshot rather than failing the task page.
        syncError = error.isOperational ? error.message : 'Could not refresh from Edorax';
        if (!error.isOperational) logger.error('Course sync failed', { taskId: task.id, message: error.message });
      }
    }
    const appUrl = await this.appUrl();
    return enrollmentShape(row, task, { syncError, appUrl, courseUrl: await this.courseUrl(row.courseId, { appUrl }) });
  }

  /**
   * What the learner did on this course, day by day, onto the task's own log.
   *
   * `task_progress_entries` is already one row per task per day and already
   * shown in the mentee's drawer, the mentor's review drawer and the round
   * review. For a course task the mentee does the work on Edorax, which
   * records the day properly — active time, chapters finished, what each
   * sitting was spent on — so the day is READ rather than typed. A retyped
   * version is a worse copy of something we can simply fetch.
   *
   * A synced day belongs to the record, not to the person it measures: it is
   * marked `source: 'edorax'`, and `taskProgressService` refuses to let the
   * mentee edit or delete one. A day they typed themselves is never touched,
   * because it is their account of the day and ours is not a correction of it.
   *
   * Safe to run on every sync: each day is upserted by (task, day).
   */
  async syncDays(row, task = null) {
    const connection = await this._connection({ required: false });
    if (!connection) return { days: 0 };

    const assignedTask = task || await models.AssignedTask.scope('withPoolWork').findByPk(row.assignedTaskId);
    if (!assignedTask?.menteeId) return { days: 0 };

    const payload = await this._orNull(() => this._call(connection, (c) => buildmentClient.getDailyProgress(c, {
      courseId: row.courseId,
      learnerEmail: row.learnerEmail,
    })));
    const days = Array.isArray(payload?.days) ? payload.days : [];
    if (!days.length) return { days: 0 };

    let written = 0;
    for (const day of days) {
      const dateKey = String(day?.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) continue;

      // Theirs stays theirs. A day the mentee wrote is their account of it,
      // and overwriting it with ours would be a correction nobody asked for.
      // eslint-disable-next-line no-await-in-loop
      const existing = await models.TaskProgressEntry.findOne({
        where: { assignedTaskId: assignedTask.id, dateKey },
      });
      if (existing && existing.source !== 'edorax') continue;

      const fields = {
        assignedTaskId: assignedTask.id,
        menteeId: assignedTask.menteeId,
        dateKey,
        note: this.dayNote(day),
        minutesSpent: Math.round(Math.max(0, Number(day.active_seconds) || 0) / 60),
        source: 'edorax',
        externalRef: payload.enrollment_id || null,
      };
      // eslint-disable-next-line no-await-in-loop
      if (existing) await existing.update(fields);
      // eslint-disable-next-line no-await-in-loop
      else await models.TaskProgressEntry.create(fields);
      written += 1;
    }
    return { days: written };
  }

  /**
   * One day, in a sentence a mentor can read without opening anything.
   *
   * Names what was finished and what it scored, because that is the question
   * — and when nothing was finished it says the time plainly rather than
   * going blank, since "showed up, finished nothing" is a real signal and
   * often the more useful one.
   */
  dayNote(day) {
    const minutes = Math.round(Math.max(0, Number(day.active_seconds) || 0) / 60);
    const finished = Array.isArray(day.chapters_completed) ? day.chapters_completed : [];
    const touched = Array.isArray(day.chapters_worked_on) ? day.chapters_worked_on : [];

    const parts = [];
    for (const chapter of finished) {
      const scored = Number.isFinite(Number(chapter.max_score)) && Number(chapter.max_score) > 0
        ? ` (${chapter.score}/${chapter.max_score})`
        : '';
      parts.push(`Finished "${chapter.title}"${scored}`);
    }
    if (!finished.length && touched.length) {
      const names = touched.slice(0, 3).map((c) => `"${c.title}"`).join(', ');
      const more = touched.length > 3 ? ` and ${touched.length - 3} more` : '';
      parts.push(`Worked on ${names}${more}`);
    }
    if (!parts.length) parts.push('On the course');
    parts.push(minutes === 1 ? '1 minute on Edorax' : `${minutes} minutes on Edorax`);
    return `${parts.join('. ')}.`;
  }

  /** Read lifecycle + progress from Buildment and reflect it on the task. */
  async sync(row, task = null) {
    if (row.lifecycle === 'CANCELLED') return row;
    const connection = await this._connection();
    const assignedTask = task || await models.AssignedTask.findByPk(row.assignedTaskId);

    let patch;
    try {
      const p = await this._call(connection, (c) => buildmentClient.getProgress(c, { courseId: row.courseId, learnerEmail: row.learnerEmail }));
      patch = {
        lifecycle: LIFECYCLES.includes(p.lifecycle) ? p.lifecycle : row.lifecycle,
        progressStatus: p.completed === true ? 'COMPLETED' : (p.status || 'NOT_STARTED'),
        overallProgress: Math.max(0, Math.min(100, Math.round(Number(p.overall_progress) || 0))),
        completedLessons: Number.isFinite(Number(p.completed_lessons)) ? Number(p.completed_lessons) : null,
        totalLessons: Number.isFinite(Number(p.total_lessons)) ? Number(p.total_lessons) : null,
        currentChapter: p.current_chapter || null,
      };
      // A task that covers some modules is done when those modules are, and its
      // bar is theirs, not the course's. The learner's one seat is shared, so
      // the course numbers above would read the same on every part.
      if (isScoped(row.moduleScope)) {
        Object.assign(patch, scopedProgress(row.moduleScope, p.modules));
      }
    } catch (error) {
      if (!(error instanceof BuildmentError) || error.upstreamStatus !== 404) throw error;
      // No progress record: fall back to the enrollment itself for access state.
      const e = await this._call(connection, (c) => buildmentClient.getEnrollment(c, row.assignedTaskId))
        .catch((inner) => { if (inner instanceof BuildmentError && inner.upstreamStatus === 404) return null; throw inner; });
      if (!e) return row;
      patch = {
        lifecycle: LIFECYCLES.includes(e.lifecycle) ? e.lifecycle : row.lifecycle,
        // The course's percentage says nothing about a part of it.
        ...(isScoped(row.moduleScope)
          ? {}
          : { overallProgress: Math.max(0, Math.min(100, Math.round(Number(e.percent_complete) || 0))) }),
      };
    }
    await row.update({ ...patch, lastSyncedAt: new Date() });
    if (assignedTask) await this._reflectOnTask(row, assignedTask);
    // The day-by-day log, from the same sync. Best effort: a task whose
    // progress moved must not be held back because the day list failed.
    await this.syncDays(row, assignedTask).catch((e) => {
      console.warn('[courses] daily log sync failed (non-fatal):', e.message);
    });

    // Pool candidates: progress past the pool's threshold selects them.
    if (assignedTask?.poolMemberId) {
      const automation = require('./poolAutomationService');
      await automation.safely('auto-select after course sync', () => automation.checkAutoSelect(assignedTask.poolMemberId));
    }
    return row;
  }

  /** Buildment progress → Pathment task status. Never moves a task backwards. */
  async _reflectOnTask(row, task) {
    const finished = row.progressStatus === 'COMPLETED' || row.lifecycle === 'COMPLETED';
    if (finished && ['assigned', 'not_started', 'in_progress', 'revision_needed'].includes(task.status)) {
      await this._completeTask(row, task);
      await this._reflectOnPool(task);
      return;
    }
    const started = row.overallProgress > 0 || row.progressStatus === 'IN_PROGRESS';
    if (started && ['assigned', 'not_started'].includes(task.status)) {
      await task.update({ status: 'in_progress', startedAt: task.startedAt || new Date() });
      await this._reflectOnPool(task);
    }
  }

  /**
   * A pool candidate's status is derived from their task statuses, and the
   * course sync is the one place a task moves with nobody touching it. Without
   * this a candidate who started or finished a course would still read as
   * "active" on the pool screen. Never fatal: the score is read from the
   * enrollment, not from this.
   */
  async _reflectOnPool(task) {
    if (!task.poolMemberId) return;
    try {
      await require('./poolWorkEvents').refreshMemberStatus(task.poolMemberId);
    } catch (error) {
      logger.warn('Pool member status not refreshed after course sync', { taskId: task.id, message: error.message });
    }
  }

  /**
   * Finishing the course on Buildment completes the task through the shared
   * review path (points, gamification, notifications) — the same route an
   * auto-graded quiz takes. If that path refuses (e.g. the assigning mentor no
   * longer reviews this clan) the task stays 'submitted' for a mentor to approve.
   */
  async _completeTask(row, task) {
    const lessons = row.totalLessons ? ` — ${row.completedLessons ?? row.totalLessons}/${row.totalLessons} lessons` : '';
    const note = `Course completed on Edorax: ${row.courseTitle}${lessons}.`;
    try {
      await require('./clanLifecycleService').assertTaskWritable(task);
      const submission = await sequelize.transaction(async (transaction) => {
        const last = await models.TaskSubmission.findOne({
          where: { assignedTaskId: task.id }, order: [['version', 'DESC']], transaction,
        });
        const version = (last?.version || 0) + 1;
        const created = await models.TaskSubmission.create({
          assignedTaskId: task.id,
          version,
          submissionText: note,
          submissionUrls: [],
          status: 'pending',
          submittedAt: new Date(),
        }, { transaction });
        await task.update({
          status: 'submitted',
          submittedAt: new Date(),
          startedAt: task.startedAt || new Date(),
          currentSubmissionVersion: version,
          isLate: task.dueDate ? new Date() > new Date(task.dueDate) : false,
        }, { transaction });
        return created;
      });
      await require('./submissionService').reviewSubmission(submission.id, task.mentorId, {
        decision: 'approved',
        isApproved: true,
        rating: 5,
        feedbackText: note,
        pointsPercent: 100,
      });
      await task.reload();
    } catch (error) {
      logger.warn('Course task could not be auto-completed', { taskId: task.id, message: error.message });
      await task.reload().catch(() => {});
    }
  }

  // ── unassign = cancel ───────────────────────────────────────────────────
  async _cancelUpstream(connection, { courseId, learnerEmail, assignedTaskId }) {
    const orgSlug = connection.metadata?.organizationSlug;
    if (!orgSlug) throw new AppError('Edorax connection is missing its organization — reconnect it in Settings → Apps.', 409, 'COURSES_NOT_CONNECTED');
    return this._call(connection, (c) => buildmentClient.cancel(c, {
      orgSlug, email: learnerEmail, courseId, externalAssignmentId: assignedTaskId,
    }));
  }

  /** Whether a task is a course task (cheap guard for the task lifecycle hooks). */
  async enrollmentForTask(taskId) {
    return models.CourseEnrollment.findOne({ where: { assignedTaskId: taskId } });
  }

  /**
   * Release the Buildment seat before a course task is cancelled or removed.
   * No-op for non-course tasks. A Buildment failure throws, so the task is NOT
   * removed while its seat is still held; "already gone" there counts as done.
   */
  async cancelForTask(task) {
    const row = await this.enrollmentForTask(task.id);
    if (!row || row.lifecycle === 'CANCELLED') return;
    // Other parts of this course still use the learner's one seat (week 6 after
    // week 5 is removed): only this task lets go. The last part to go releases it.
    const others = await this.liveTasksOnCourse(task.menteeId, row.courseId, { exceptTaskId: task.id });
    if (others.length) {
      await row.update({ lifecycle: 'CANCELLED' });
      return;
    }
    const connection = await this._connection({ required: false });
    if (!connection) {
      // Workspace disconnected Buildment: nothing we can release from here.
      logger.warn('Course task removed without an Edorax connection; seat not released', { taskId: task.id });
    } else {
      try {
        await this._cancelUpstream(connection, { courseId: row.courseId, learnerEmail: row.learnerEmail, assignedTaskId: task.id });
      } catch (error) {
        if (!(error instanceof BuildmentError) || error.upstreamStatus !== 404) {
          if (error instanceof BuildmentError) {
            throw new AppError(`Could not cancel the Edorax enrollment (${error.message}). The task was not changed — try again.`, 502, 'BUILDMENT_ERROR');
          }
          throw error;
        }
      }
      coursesCache.delete(connection.organizationId);
    }
    await row.update({ lifecycle: 'CANCELLED' });
  }

  // ── background ──────────────────────────────────────────────────────────
  /** One pass over this workspace's open enrollments, least-recently-synced first. */
  async syncActive({ limit = 200 } = {}) {
    if (!(await this._connection({ required: false }))) return { synced: 0 };
    const rows = await models.CourseEnrollment.findAll({
      where: { lifecycle: { [Op.in]: OPEN_LIFECYCLES } },
      include: [{
        // Scoped in explicitly: AssignedTask's default scope hides pool work,
        // and a selection pool's course tasks need syncing just as much as a
        // clan's — their progress IS the candidate's score.
        model: models.AssignedTask.scope('withPoolWork'), as: 'assignedTask', required: true,
        where: { status: { [Op.notIn]: ['completed', 'cancelled', 'submitted'] } },
      }],
      order: [[sequelize.literal('"CourseEnrollment"."last_synced_at" ASC NULLS FIRST')]],
      limit,
    });
    let synced = 0;
    for (const row of rows) {
      try {
        await this.sync(row, row.assignedTask);
        synced += 1;
      } catch (error) {
        logger.warn('Course sync skipped', { taskId: row.assignedTaskId, message: error.message });
        if (error.code === 'COURSES_NOT_CONNECTED') break; // keys rejected: stop this workspace's pass
      }
    }
    return { synced };
  }
}

module.exports = new CourseService();
