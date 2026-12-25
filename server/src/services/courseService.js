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
const { VISIBLE_MEMBERSHIP_STATUSES } = require('../config/membership');
const { isPoolClan } = require('../config/clanKinds');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const { PERMISSIONS } = require('../config/permissions');
const {
  moduleKeyOf, isScoped, scopedProgress, courseModules, shareRefusal, completedClash, scopeFromKeys,
} = require('./courseModuleScope');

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
const STANDING_CONCURRENCY = 6;          // Edorax status reads at once, for a whole clan's standing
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
  if (status === 400) return new ValidationError('Edorax rejected the enrollment. Check the mentee\'s email address.');
  return error;
}

/**
 * The mentee has already finished this course (or this part of it). Assigning
 * it again is allowed, but only on purpose: the assigner sees this, decides,
 * and sends `force`. The new task then completes from the finished record.
 */
function alreadyCompleted({ where = 'this_workspace', completedAt = null } = {}) {
  const when = completedAt ? ` on ${new Date(completedAt).toISOString().slice(0, 10)}` : '';
  const place = where === 'other_workspace' ? ' in another workspace'
    : where === 'edorax' ? ' on Edorax' : '';
  const error = new AppError(
    `This mentee already completed this course${place}${when}. Assign it again on purpose to give it to them anyway.`,
    409, 'COURSE_ALREADY_COMPLETED',
  );
  error.errors = [{ field: 'course', message: 'already_completed', where, completedAt }];
  return error;
}

/**
 * The course is open in another clan of the mentee's (one they left, or one
 * they are also in). Never given again
 * silently: the new clan's mentor is told where and how far they got, and
 * assigns it on purpose (`force`). The new task shares the Edorax seat, so
 * that progress carries over.
 */
function assignedInPreviousClan({ clanName = null, progress = 0 } = {}) {
  const where = clanName ? ` in ${clanName}` : ' in another clan';
  const error = new AppError(
    `This mentee was already assigned this course${where}${progress ? ` and is ${progress}% through it` : ''}. Assign it on purpose to give it to them in this clan; their progress carries over.`,
    409, 'COURSE_ASSIGNED_IN_PREVIOUS_CLAN',
  );
  error.errors = [{ field: 'course', message: 'assigned_in_previous_clan', clanName, progress }];
  return error;
}

/** Edorax's lifecycle → whether the learner has finished. */
const isFinished = (lifecycle, status) => lifecycle === 'COMPLETED' || status === 'COMPLETED';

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
    return clanId;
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
        results.push({ menteeId, ok: true, ...(await this._enrollLearner(prepared, menteeId, user.id, { force: false })) });
      } catch (error) {
        if (!error.isOperational) logger.error('Course enrollment failed', { menteeId, message: error.message });
        results.push({ menteeId, ok: false, error: error.isOperational ? error.message : 'Could not enroll on Edorax', code: error.code || null });
      }
    }
    coursesCache.delete(prepared.connection.organizationId); // seats were just taken
    return { results, enrolled: results.filter((r) => r.ok).length };
  }

  async _enrollLearner({ connection, course }, menteeId, mentorId, { force = false, existingEnrollment: knownEnrollment = undefined } = {}) {
    const learnerEmail = await this._learnerEmail(menteeId);

    // An earlier "Enroll" that was never assigned still holds its seat: reuse
    // that enrollment rather than asking for a second one.
    let assignmentId = crypto.randomUUID();
    const existing = knownEnrollment === undefined
      ? await this._orNull(() => this._call(connection, (c) => buildmentClient.findEnrollment(c, { courseId: course.courseId, learnerEmail })))
      : knownEnrollment;
    // Finished on this organization's seat with no Pathment task to show it
    // (assigned before, the task since removed): say so before re-enrolling.
    if (existing?.lifecycle === 'COMPLETED' && !force) throw alreadyCompleted({ where: 'edorax' });
    const existingId = existing && LIVE_LIFECYCLES.includes(existing.lifecycle) ? existing.external_assignment_id : null;
    if (UUID.test(existingId || '')) {
      const holder = await models.AssignedTask.findByPk(existingId, { attributes: ['id', 'status'] });
      if (holder && !(force && ['completed', 'cancelled'].includes(holder.status))) {
        throw new AppError('This mentee already has this course assigned as a task.', 409, 'COURSE_ALREADY_ASSIGNED');
      }
      if (!holder) assignmentId = existingId;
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
      externalEnrollmentId: result.enrollment_id || null,
    };
  }

  // ── one seat, several tasks ───────────────────────────────────────────────
  /**
   * This mentee's live course tasks on one course (not cancelled, seat not
   * released). Read from the task side, which is workspace-scoped, so another
   * workspace's rows for the same course can never be counted.
   */
  async liveTasksOnCourse(menteeId, courseId, { exceptTaskId = null, forClanId = null } = {}) {
    if (!menteeId || !courseId) return [];
    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { menteeId, status: { [Op.ne]: 'cancelled' }, ...(exceptTaskId ? { id: { [Op.ne]: exceptTaskId } } : {}) },
      attributes: ['id', 'status', 'clanId'],
    });
    if (!tasks.length) return [];
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const rows = await models.CourseEnrollment.findAll({
      where: { assignedTaskId: { [Op.in]: tasks.map((t) => t.id) }, courseId, lifecycle: { [Op.ne]: 'CANCELLED' } },
    });
    // The task's own status rides along: a finished task's seat is still held,
    // but what it covers is done rather than "assigned".
    const left = forClanId ? await this._clansLeftBehind(menteeId, rows.map((r) => byId.get(r.assignedTaskId)?.clanId), forClanId) : new Set();
    for (const row of rows) {
      const task = byId.get(row.assignedTaskId);
      row.taskStatus = task?.status || null;
      row.taskClanId = task?.clanId || null;
      row.leftBehind = Boolean(row.taskClanId && left.has(row.taskClanId));
    }
    return rows;
  }

  /**
   * Of these clans, the ones whose course work does not stop `forClanId`
   * assigning the course: every OTHER clan. Each clan's mentors manage their
   * own work. A mentee moved on, or is in two clans at once (a standing clan
   * and the one they were added to), and the other clan's task stays with
   * that clan's mentor. The new clan is told and assigns on purpose; the two
   * tasks share the one Edorax seat, so progress is never counted from zero.
   * Inside one clan a second copy is still refused.
   */
  async _clansLeftBehind(menteeId, clanIds, forClanId) {
    return new Set(clanIds.filter((id) => id && id !== forClanId));
  }

  /** Where an open task in another clan is, and how far along: the clan's name and the furthest progress. */
  async _previousClanFacts(rows) {
    const progress = Math.max(0, ...rows.map((r) => Math.max(0, Math.min(100, Math.round(Number(r.overallProgress) || 0)))));
    const clan = rows[0]?.taskClanId ? await models.Clan.findByPk(rows[0].taskClanId, { attributes: ['name'] }) : null;
    return { clanName: clan?.name || null, progress };
  }

  /**
   * The seat a new task on this course would use, from the mentee's rows in
   * this workspace. Open tasks follow the part rules (no overlap, a whole
   * course stands alone). Finished ones clash only when they cover what the
   * new task would — and then only until the assigner says `force`.
   * Returns the row whose seat to share, or null when Edorax must be asked.
   */
  async seatFor(menteeId, courseId, moduleScope, { force = false, exceptTaskId = null, clanId = null } = {}) {
    const live = await this.liveTasksOnCourse(menteeId, courseId, { exceptTaskId, forClanId: clanId });
    if (!live.length) return null;
    const open = live.filter((row) => row.taskStatus !== 'completed');
    const done = live.filter((row) => row.taskStatus === 'completed');
    // An open task in another clan does not block for good: this clan can
    // assign the course on the same seat, but only on purpose, once its
    // mentor has seen where it stands.
    const blocking = open.filter((row) => !row.leftBehind);
    if (blocking.length) this.assertShareable(blocking, moduleScope);
    const behind = open.filter((row) => row.leftBehind);
    if (behind.length && !force && shareRefusal(behind, moduleScope)) {
      const { clanName, progress } = await this._previousClanFacts(behind);
      throw assignedInPreviousClan({ clanName, progress });
    }
    const clash = completedClash(done, moduleScope);
    if (clash.length && !force) {
      const at = clash.map((row) => row.updatedAt).filter(Boolean).sort().pop() || null;
      throw alreadyCompleted({ where: 'this_workspace', completedAt: at });
    }
    return open[0] || done[0];
  }

  /**
   * Edorax's answer for a learner who has no course task here: finished
   * somewhere on Edorax already? Best effort — an older Edorax without the
   * endpoint, or one that is down, must not stop an assignment.
   */
  async _finishedOnEdorax(connection, courseId, learnerEmail) {
    try {
      const status = await this._orNull(() => this._call(connection, (c) => buildmentClient.getLearnerCourseStatus(c, { courseId, learnerEmail })));
      return status && isFinished(status.lifecycle, status.state) ? status : null;
    } catch (error) {
      if (error.code === 'COURSES_NOT_CONNECTED') throw error;
      logger.warn('Edorax course status unavailable', { courseId, message: error.message });
      return null;
    }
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
   * The seat a new task is about to share is Pathment's own record, and it can
   * outlive the enrollment on Edorax: removed or cancelled there, the mentee
   * would get a task whose course does not open and never syncs. Ask Edorax
   * first; when the enrollment is gone, make it again before the task uses it.
   * Every path that shares a seat comes through here.
   */
  async _confirmSeat(holder, menteeId, mentorId, { force = false } = {}) {
    const { connection, course } = await this.prepare(holder.courseId, { checkSeats: false });
    const learnerEmail = await this._learnerEmail(menteeId);
    const asked = async (run) => {
      try { return await run(); } catch (error) { throw isUnreachable(error) ? unreachable() : error; }
    };
    const existing = await asked(() => this._orNull(() => this._call(connection, (c) => buildmentClient.findEnrollment(c, { courseId: course.courseId, learnerEmail }))));

    if (existing && LIVE_LIFECYCLES.includes(existing.lifecycle)) {
      if (existing.lifecycle === 'COMPLETED' && !force) {
        throw alreadyCompleted({ where: 'edorax', completedAt: existing.completed_at || null });
      }
      await holder.update({
        externalEnrollmentId: existing.enrollment_id || holder.externalEnrollmentId,
        lifecycle: existing.lifecycle,
        lastSyncedAt: null,
      });
      return { course, learnerEmail };
    }

    const refreshed = await this.prepare(holder.courseId); // a seat is about to be taken: is there one?
    const seat = await asked(() => this._enrollLearner(refreshed, menteeId, mentorId, { force, existingEnrollment: existing }));
    if (!LIVE_LIFECYCLES.includes(seat.lifecycle)) {
      throw new AppError('Edorax did not confirm an active enrollment, so the course was not assigned.', 409, 'COURSE_ENROLLMENT_NOT_ACTIVE');
    }
    await holder.update({
      externalEnrollmentId: seat.externalEnrollmentId || holder.externalEnrollmentId,
      lifecycle: seat.lifecycle,
      lastSyncedAt: null,
    });
    coursesCache.delete(refreshed.connection.organizationId);
    return { course: refreshed.course, learnerEmail: seat.learnerEmail };
  }

  /**
   * Take the seat for one mentee BEFORE any task exists. Nothing in Pathment
   * changes if Edorax refuses or cannot be reached. Reuses a seat an earlier,
   * failed attempt left behind (Edorax's enroll is idempotent on the id).
   *
   * A mentee who already holds a seat through another task on this course
   * shares it: Edorax confirms the seat, no second one is taken, `shared: true`, and the new
   * task gets an id of its own. Edorax reads progress by course and learner,
   * so every task on the seat sees the same report.
   */
  async enrollAhead(courseId, menteeId, mentorId, { moduleScope = null, force = false, clanId = null } = {}) {
    const holder = await this.seatFor(menteeId, courseId, moduleScope, { force, clanId });
    if (holder) {
      const { course, learnerEmail } = await this._confirmSeat(holder, menteeId, mentorId, { force });
      return { courseId: course.courseId, assignmentId: crypto.randomUUID(), learnerEmail, shared: true };
    }
    const prepared = await this.prepare(courseId);
    if (!force) {
      // Finished on Edorax with no task here: on their own, or through another
      // organization. Ask before giving it to them again.
      const finished = await this._finishedOnEdorax(prepared.connection, prepared.course.courseId, await this._learnerEmail(menteeId));
      if (finished?.through === 'ANOTHER_ORGANIZATION') {
        // Edorax keeps one seat per learner and course, and that seat is another
        // organization's: assigning it again here is not possible, on purpose or not.
        throw new AppError(
          'This mentee already completed this course on Edorax through another organization, so it cannot be assigned to them here.',
          409, 'COURSE_ENROLLED_ELSEWHERE',
        );
      }
      if (finished) throw alreadyCompleted({ where: 'edorax', completedAt: finished.completed_at || null });
    }
    let seat;
    try {
      seat = await this._enrollLearner(prepared, menteeId, mentorId, { force });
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
  async prepareEnrolled(courseId, assignmentId, menteeId, { moduleScope = null, force = false, clanId = null } = {}) {
    const { connection, course } = await this.prepare(courseId, { checkSeats: false });
    const notEnrolled = () => new AppError('This mentee is not enrolled in the course on Edorax yet. Enroll them first.', 409, 'COURSE_NOT_ENROLLED');
    if (!UUID.test(assignmentId || '')) throw notEnrolled();
    if (await models.AssignedTask.findByPk(assignmentId, { attributes: ['id'] })) {
      throw new AppError('This mentee already has this course assigned as a task.', 409, 'COURSE_ALREADY_ASSIGNED');
    }
    // Another part of a course the mentee already holds a seat on: the seat is
    // the one their other task recorded, so there is nothing to ask Edorax.
    const holder = await this.seatFor(menteeId, course.courseId, moduleScope, { force, clanId });
    if (holder) {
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
          throw new ValidationError('This enrollment belongs to a task. Cancel the task instead');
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
      // The learner may already be part-way through (they started on their
      // own, or on an earlier assignment): read it on first view and on the
      // worker's next pass, never "fresh" before anything was read.
      lastSyncedAt: null,
    });
  }

  /**
   * Enroll the task's mentee and record the enrollment. Throws → caller removes
   * the task. When the mentee was enrolled ahead of the task (`enrolled`), only
   * the record is written and a failure leaves that enrollment for a retry.
   */
  async enrollForTask(assignedTask, { connection, course, enrolled = null, moduleScope = null, force = true }) {
    if (enrolled) return this._record(assignedTask, course, enrolled, moduleScope);
    // The pool and round paths come straight here. A mentee who already holds
    // a seat on this course shares it rather than enrolling again — a second
    // enroll would re-point Edorax's seat at this task, and cancelling either
    // task would then cancel it under the other. They assign automatically
    // with nobody to ask, so a finished course is given on purpose (`force`)
    // and completes from the finished record.
    const holder = await this.seatFor(assignedTask.menteeId, course.courseId, moduleScope, { force, exceptTaskId: assignedTask.id, clanId: assignedTask.clanId || null });
    if (holder) {
      // Shared only once Edorax confirms it: nobody is watching this path, so a
      // seat that is gone there would leave a course that never opens.
      await this._confirmSeat(holder, assignedTask.menteeId, assignedTask.mentorId, { force });
      return this._record(assignedTask, course, {
        learnerEmail: holder.learnerEmail, externalEnrollmentId: holder.externalEnrollmentId, lifecycle: holder.lifecycle,
      }, moduleScope);
    }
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
      // Work done before the task existed is marked as such, by module.
      const since = assignedTask?.assignedAt || assignedTask?.createdAt || null;
      if (isScoped(row.moduleScope)) {
        Object.assign(patch, scopedProgress(row.moduleScope, p.modules, { since }));
      } else if (Array.isArray(p.modules) && p.modules.length) {
        // A whole-course task shows every module too: what is done, what is
        // under way — including what they finished before it was assigned.
        patch.moduleProgress = courseModules(p.modules, { since });
      }
    } catch (error) {
      if (!(error instanceof BuildmentError) || error.upstreamStatus !== 404) throw error;
      // No progress record: fall back to the enrollment itself for access state.
      // By course + learner, not by this task's id: a part sharing a seat, or
      // a seat a later enroll re-pointed, is not filed under this id on Edorax.
      const e = await this._call(connection, (c) => buildmentClient.findEnrollment(c, { courseId: row.courseId, learnerEmail: row.learnerEmail }))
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
      await this._tellRound(row, task);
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
    const lessons = row.totalLessons ? ` (${row.completedLessons ?? row.totalLessons}/${row.totalLessons} lessons)` : '';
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

  /**
   * A candidate in a selection round finished a course. Nobody hands a course
   * in, so without this the round's people never hear: its mentors (in the
   * mentor area) and the programme's round admins (in the admin area) are
   * told who finished what, and whether it completed or still needs an
   * approval. Once per task. Never fatal: the task is already where it is.
   */
  async _tellRound(row, task) {
    try {
      // Only once the finish landed on the task: completed, or handed in for approval.
      if (!task.clanId || !['completed', 'submitted'].includes(task.status)) return;
      const clan = await models.Clan.findByPk(task.clanId, { attributes: ['id', 'name', 'kind', 'programId', 'createdBy'] });
      if (!clan || !isPoolClan(clan)) return;

      const mentorRows = await models.ClanMembership.findAll({
        where: { clanId: clan.id, role: { [Op.in]: ['lead_mentor', 'co_mentor', 'core_team'] }, status: { [Op.in]: VISIBLE_MEMBERSHIP_STATUSES } },
        attributes: ['userId'],
      });
      const mentors = new Set(mentorRows.map((m) => m.userId));
      if (task.mentorId) mentors.add(task.mentorId);
      mentors.delete(task.menteeId);
      const { holdersOf } = require('./poolWorkEvents');
      const admins = (await holdersOf({ programId: clan.programId, createdById: clan.createdBy }, PERMISSIONS.POOL_REVIEW))
        .filter((id) => id && id !== task.menteeId && !mentors.has(id));
      if (!mentors.size && !admins.length) return;

      const mentee = await models.User.findByPk(task.menteeId, { attributes: ['firstName', 'lastName'] });
      const who = mentee ? `${mentee.firstName || ''} ${mentee.lastName || ''}`.trim() || 'A candidate' : 'A candidate';
      const course = row.courseTitle || 'a course';
      const completed = task.status === 'completed';
      const lessons = row.totalLessons ? ` (${row.completedLessons ?? row.totalLessons}/${row.totalLessons} lessons)` : '';
      const payload = (actionUrl) => ({
        title: `${who} completed “${course}”`,
        message: completed
          ? `${who} finished the course on Edorax${lessons} in ${clan.name}. The task is marked complete, so they are ready for your decision.`
          : `${who} finished the course on Edorax${lessons} in ${clan.name}. The task is waiting for your approval.`,
        actionUrl,
        actionLabel: 'Open candidate',
        relatedEntityType: 'assigned_task',
        relatedEntityId: task.id,
        emailSubject: `${who} completed “${course}” in ${clan.name}`,
        clanId: clan.id,
      });
      const orchestrator = require('./notificationOrchestrator');
      if (mentors.size) {
        await orchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.ROUND_COURSE_COMPLETED,
          recipients: [...mentors].map((userId) => ({ userId })),
          payload: payload(`/mentor/review?clan=${clan.id}&mentee=${task.menteeId}`),
          dedupe: { relatedEntityType: 'round_course_completed', relatedEntityId: task.id },
        });
      }
      if (admins.length) {
        await orchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.ROUND_COURSE_COMPLETED,
          recipients: admins.map((userId) => ({ userId })),
          payload: payload(`/admin/pools/rounds/${clan.id}?tab=candidates&mentee=${task.menteeId}`),
          dedupe: { relatedEntityType: 'round_course_completed_admin', relatedEntityId: task.id },
        });
      }
    } catch (error) {
      logger.warn('Round not told about a finished course', { taskId: task.id, message: error.message });
    }
  }

  // ── unassign = cancel ───────────────────────────────────────────────────
  async _cancelUpstream(connection, { courseId, learnerEmail, assignedTaskId }) {
    const orgSlug = connection.metadata?.organizationSlug;
    if (!orgSlug) throw new AppError('Edorax connection is missing its organization. Reconnect it in Settings → Apps.', 409, 'COURSES_NOT_CONNECTED');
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
            throw new AppError(`Could not cancel the Edorax enrollment (${error.message}). The task was not changed. Try again.`, 502, 'BUILDMENT_ERROR');
          }
          throw error;
        }
      }
      coursesCache.delete(connection.organizationId);
    }
    await row.update({ lifecycle: 'CANCELLED' });
  }

  // ── standing: what each mentee already has of a course ────────────────────
  /**
   * Where each mentee stands on one course, for the assign drawer to show
   * BEFORE anyone assigns it: nothing yet, already assigned here, started or
   * finished — here, in another Pathment workspace, or on Edorax itself.
   *
   *   state   'none' | 'assigned' | 'started' | 'completed'
   *   where   'this_workspace' | 'other_workspace' | 'edorax' | null
   *   canForce  false only where assigning again cannot work (another
   *             organization holds the learner's one Edorax seat)
   *
   * Nothing about another workspace is returned but the state, progress and
   * date: not its name, its task or who assigned it.
   */
  async standing(courseId, menteeIds, user, requestedClanId = null) {
    const connection = await this._connection();
    // "Not this workspace" below must name the workspace of THIS request, never
    // a default one a context-free caller would fall back to.
    const organizationId = requireWorkspaceId();
    // Only a course this workspace can assign: the check is about assigning
    // it, and must not answer for a course only another workspace offers.
    if (!(await this.listCourses()).some((c) => c.courseId === courseId)) {
      throw new ValidationError('That course is not available to your workspace on Edorax');
    }
    const one = async (menteeId) => {
      try {
        const clanId = await this._assertCanAssign(user, menteeId, requestedClanId);
        return { menteeId, ...(await this._standingOne(connection, organizationId, courseId, menteeId, clanId)) };
      } catch (error) {
        if (error.code === 'COURSES_NOT_CONNECTED') throw error;
        if (!error.isOperational) logger.error('Course standing failed', { menteeId, message: error.message });
        return { menteeId, state: 'unknown', where: null, error: error.isOperational ? error.message : 'Could not check this mentee' };
      }
    };
    // A whole clan is checked at once, and a mentee with nothing here costs an
    // Edorax call: a few at a time, in order, so 100 mentees is not 100 waits.
    const results = new Array(menteeIds.length);
    let next = 0;
    const worker = async () => {
      while (next < menteeIds.length) {
        const i = next++;
        // eslint-disable-next-line no-await-in-loop
        results[i] = await one(menteeIds[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(STANDING_CONCURRENCY, menteeIds.length) }, worker));
    return { courseId, results };
  }

  async _standingOne(connection, organizationId, courseId, menteeId, clanId = null) {
    const pct = (n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));

    // 1. Here: this workspace's course tasks (scoped as every read is).
    const here = await this.liveTasksOnCourse(menteeId, courseId, { forClanId: clanId });
    const open = here.filter((row) => row.taskStatus !== 'completed' && !row.leftBehind);
    if (open.length) {
      const scoped = open.every((row) => isScoped(row.moduleScope));
      return {
        state: 'assigned', where: 'this_workspace', progress: Math.max(...open.map((r) => pct(r.overallProgress))),
        completedAt: null, taskId: open[0].assignedTaskId, partial: scoped, canForce: false,
      };
    }
    const done = here.filter((row) => row.taskStatus === 'completed');
    const wholeDone = done.find((row) => !isScoped(row.moduleScope));
    if (wholeDone) {
      return { state: 'completed', where: 'this_workspace', progress: 100, completedAt: wholeDone.updatedAt, taskId: wholeDone.assignedTaskId, partial: false, canForce: true };
    }

    // Assigned in another clan: asked about before anything
    // Edorax says, so the mentor sees that it was assigned, where, and how far
    // they got, rather than only a percentage. They can still give it here.
    const behind = here.filter((row) => row.taskStatus !== 'completed' && row.leftBehind);
    if (behind.length) {
      const { clanName, progress } = await this._previousClanFacts(behind);
      return {
        state: 'assigned', where: 'previous_clan', clanName, progress, completedAt: null, taskId: null,
        partial: behind.every((r) => isScoped(r.moduleScope)), canForce: true,
      };
    }
    // 2. Another Pathment workspace. A person is one account across
    // workspaces and Edorax is one platform, so a course they finished in
    // another programme is still finished. Deliberately unscoped
    // (skipOrganizationScope) and read for THIS mentee and course only; only
    // state, progress and date leave this method.
    const elsewhereTasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { menteeId, organizationId: { [Op.ne]: organizationId }, status: { [Op.ne]: 'cancelled' } },
      attributes: ['id', 'status'],
      skipOrganizationScope: true,
    });
    if (elsewhereTasks.length) {
      const statusOf = new Map(elsewhereTasks.map((t) => [t.id, t.status]));
      const rows = await models.CourseEnrollment.findAll({
        where: { assignedTaskId: { [Op.in]: [...statusOf.keys()] }, courseId, lifecycle: { [Op.ne]: 'CANCELLED' }, moduleScope: null },
        attributes: ['assignedTaskId', 'lifecycle', 'progressStatus'],
      });
      // Only "finished" crosses over — no date, no progress, nothing about
      // the other workspace's work in flight.
      const finished = rows.find((r) => statusOf.get(r.assignedTaskId) === 'completed' || isFinished(r.lifecycle, r.progressStatus));
      if (finished) {
        return { state: 'completed', where: 'other_workspace', progress: 100, completedAt: null, taskId: null, partial: false, canForce: true };
      }
    }

    // 3. Edorax: on their own, through this organization with no task here,
    // or through another organization. Best effort.
    let status = null;
    try {
      const learnerEmail = await this._learnerEmail(menteeId);
      status = await this._orNull(() => this._call(connection, (c) => buildmentClient.getLearnerCourseStatus(c, { courseId, learnerEmail })));
    } catch (error) {
      if (error.code === 'COURSES_NOT_CONNECTED') throw error;
      status = null;
    }
    if (status && status.state && status.state !== 'NONE') {
      const elsewhereOrg = status.through === 'ANOTHER_ORGANIZATION';
      if (isFinished(status.lifecycle, status.state)) {
        return { state: 'completed', where: 'edorax', progress: 100, completedAt: status.completed_at || null, taskId: null, partial: false, canForce: !elsewhereOrg };
      }
      const progress = pct(status.percent_complete);
      if (progress > 0) return { state: 'started', where: 'edorax', progress, completedAt: null, taskId: null, partial: false, canForce: !elsewhereOrg };
    }
    // Parts finished here, the rest not: they can be given the rest.
    if (done.length) {
      return { state: 'started', where: 'this_workspace', progress: Math.max(...done.map((r) => pct(r.overallProgress))), completedAt: null, taskId: null, partial: true, canForce: true };
    }
    return { state: 'none', where: null, progress: 0, completedAt: null, taskId: null, partial: false, canForce: true };
  }

  // ── background ──────────────────────────────────────────────────────────
  /**
   * One pass over this workspace's open enrollments, least-recently-synced
   * first. A row Edorax already calls COMPLETED is included while its task is
   * still open: completing the task can fail (the clan was read-only, the
   * mentor had left), and without a retry it stayed "in progress" for good.
   */
  async syncActive({ limit = 200 } = {}) {
    if (!(await this._connection({ required: false }))) return { synced: 0 };
    const rows = await models.CourseEnrollment.findAll({
      where: { lifecycle: { [Op.in]: [...OPEN_LIFECYCLES, 'COMPLETED'] } },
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
