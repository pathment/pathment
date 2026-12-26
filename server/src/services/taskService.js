const { models, sequelize } = require('../db');
const { NotFoundError, ForbiddenError, ValidationError } = require('../utils/errors/errorTypes');
const { Op } = require('sequelize');
const notificationOrchestrator = require('./notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { endOfDayInZone } = require('../utils/timezone');
const authzService = require('./authzService');
const clanLifecycleService = require('./clanLifecycleService');
const { PERMISSIONS } = require('../config/permissions');
const { pointsForDifficulty } = require('../config/points');
const { difficultyWeight } = require('../config/scoring');
const interviewKitService = require('./interviewKitService');
const quizKitService = require('./quizKitService');
const courseService = require('./courseService');
const logger = require('../utils/logger');
const { resolveMenteeClanId, listMenteeClans, clanScopedWhere } = require('./menteeClanScope');
const { toStringList } = require('../utils/multipartFields');
const { isProgrammeClan, isNonProgrammeClan } = require('../config/clanKinds');

/**
 * The statuses a mentee may set on their own task.
 *
 * Exactly one: picking it up. Submitting is done by sending work, and every
 * state after that belongs to whoever reviews it.
 */
const MENTEE_SETTABLE_STATUSES = ['in_progress'];

/** Guess a resource's kind from its URL (mirrors the roadmap step normalizer). */
function inferResourceType(url) {
  const u = String(url || '').toLowerCase();
  if (/youtube\.com|youtu\.be/.test(u)) return 'video';
  if (/docs\.google|drive\.google/.test(u)) return 'document';
  if (/github\.com/.test(u)) return 'repo';
  if (/freecodecamp|udemy|coursera|edx|scrimba|course/.test(u)) return 'course';
  return 'link';
}

/** Normalize an incoming resources array → TaskResource field objects. Drops
 *  entries without a URL; caps at 40. Same shape roadmap steps use. */
function normalizeResources(resources) {
  if (!Array.isArray(resources)) return [];
  return resources.map((r, i) => {
    const url = String(r?.url || '').trim();
    if (!url) return null;
    const title = (String(r?.title || r?.label || '').trim() || url).slice(0, 255);
    return {
      title,
      url,
      resourceType: r?.resourceType ? String(r.resourceType).slice(0, 50) : inferResourceType(url),
      description: r?.description ? String(r.description) : null,
      displayOrder: i,
    };
  }).filter(Boolean).slice(0, 40);
}

/**
 * Merge a mentee's per-assignment overrides over the shared RoadmapTask so the
 * mentee/mentor see the tailored copy. Overrides are null by default → roadmap
 * defaults. Keeps the raw *Override fields on the object too, so the mentor edit
 * drawer can read what was customized.
 */
function applyTaskOverrides(taskInstance) {
  if (!taskInstance) return taskInstance;
  const t = typeof taskInstance.toJSON === 'function' ? taskInstance.toJSON() : { ...taskInstance };
  const rt = t.roadmapTask;
  if (rt) {
    const ac = t.acceptanceCriteriaOverride;
    const res = t.resourcesOverride;
    t.roadmapTask = {
      ...rt,
      type: t.typeOverride ?? rt.type,
      title: t.titleOverride ?? rt.title,
      description: t.descriptionOverride ?? rt.description,
      deliverable: t.deliverableOverride ?? rt.deliverable,
      acceptanceCriteria: Array.isArray(ac) && ac.length ? ac : rt.acceptanceCriteria,
      resources: Array.isArray(res) ? res : rt.resources,
    };
  }
  t.hasOverrides = !!(t.typeOverride || t.titleOverride || t.descriptionOverride || t.deliverableOverride
    || (Array.isArray(t.acceptanceCriteriaOverride) && t.acceptanceCriteriaOverride.length)
    || Array.isArray(t.resourcesOverride) || t.mentorNote);

  // Convenience fields for the UI: where the task came from + its effective points.
  const rmName = rt && rt.roadmap ? rt.roadmap.name : null;
  t.source = t.isCustomTask ? 'custom' : 'roadmap';
  t.roadmapName = t.isCustomTask ? null : rmName;
  // Prefer assignment override (mentor-set task value), then step, then difficulty.
  t.points = t.pointsBase != null
    ? Number(t.pointsBase)
    : (rt?.pointsBase != null
      ? Number(rt.pointsBase)
      : (rt?.difficulty != null ? pointsForDifficulty(rt.difficulty) : null));
  t.talkIds = t.talkIds || rt?.talkIds || [];
  return t;
}

class TaskService {
  /**
   * Deprecated: week-curriculum auto-assignment was removed. Onboarding is now
   * fully mentor-driven (mentor assigns roadmaps + tasks). Kept as a safe no-op
   * so any residual caller does nothing rather than erroring.
   */
  async autoAssignWeekTasks() {
    return { assignedTasks: [] };
  }

  /**
   * Create custom task (mentor creates for specific mentee)
   */
  async createCustomTask(data, mentorId) {
    const {
      menteeId,
      roadmapTaskId, // NEW: If provided, assign existing roadmap task
      trackId, // Optional: personal lane this task belongs to
      scheduleSlotId, // Optional: schedule slot origin for recurring tasks
      occurrenceDate, // Optional: specific occurrence date (YYYY-MM-DD)
      clanId: requestedClanId,
      title,
      description,
      type,
      difficulty,
      dueDate,
      pointsBase,
      deliverable,
      acceptanceCriteria,
      resources, // Optional: learning resources (links) attached to the task
      openSourceOrgIds,
      talkIds,
      discussionGroupId
    } = data;
    let { enrollmentId } = data;

    const clanId = await resolveMenteeClanId(menteeId, requestedClanId, { actorId: mentorId });
    if (!clanId) throw new ValidationError('Mentee has no clan membership to attach this task to');
    const taskClan = await models.Clan.findByPk(clanId);
    await clanLifecycleService.assertClanWritable(clanId);
    const actor = await models.User.findByPk(mentorId);
    if (!await authzService.can(actor, PERMISSIONS.TASK_ASSIGN, await authzService.scopeOfClan(clanId))) throw new ForbiddenError('You cannot assign work in this clan');
    if (isNonProgrammeClan(taskClan)) {
      if (enrollmentId) throw new ValidationError('Work in this clan cannot use a program enrollment');
      enrollmentId = null;
    }

    // Resolve the active enrollment if the caller didn't supply one (the assign
    // drawer only knows the mentee). Falls back to most-recent enrollment.
    if (!enrollmentId && isProgrammeClan(taskClan)) {
      const membership = await models.ClanMembership.findOne({
        where: { userId: menteeId, clanId, role: 'mentee' },
        attributes: ['enrollmentId']
      });
      enrollmentId = membership?.enrollmentId || null;
      if (!enrollmentId) {
        const enrollment = await models.Enrollment.findOne({ where: { menteeId, programId: taskClan.programId } });
        if (!enrollment) throw new NotFoundError('Mentee has no enrollment to attach this task to');
        enrollmentId = enrollment.id;
      }
    }

    // Verify the mentor is responsible for this mentee - via a legacy 1:1 match
    // OR (the current model) a shared clan where the mentor leads/co-mentors and
    // the mentee is an active member.
    const isMentor = await this._isMentorForMentee(mentorId, menteeId);
    if (!isMentor) throw new ForbiddenError('You are not the mentor for this mentee');

    const orgIds = Array.isArray(openSourceOrgIds) ? openSourceOrgIds : (data.openSourceOrgId ? [data.openSourceOrgId] : []);
    if (type === 'open_source' && !orgIds.length) {
      throw new ValidationError('At least one open source organization is required for open source tasks');
    }

    const resolvedTalkIds = Array.isArray(talkIds) ? talkIds : (data.talkId ? [data.talkId] : []);
    if (type === 'talk' && !resolvedTalkIds.length) {
      throw new ValidationError('At least one talk is required for talk tasks');
    }

    // Older clients may still send the former recurring pseudo-type.
    if (type === 'recurring') {
      const rec = data.recurring || {};
      return this.createCustomTask({ ...data, type: rec.type || 'discussion', recurring: undefined,
        schedule: { ...rec, mode: 'weekly', timezone: rec.timezone || 'UTC',
          startsOn: rec.startsOn || new Date().toISOString().slice(0, 10),
          timeLocal: rec.timeLocal || '09:00', daysOfWeek: rec.daysOfWeek?.length ? rec.daysOfWeek.map(Number) : [1] } }, mentorId);
    }

    // Checked before any rows exist, so a bad link cannot leave an orphan task.
    // A group has its own schedule, so the task itself is assigned right away.
    let discussionGroup = null;
    if (type === 'group_discussion') {
      if (!discussionGroupId) throw new ValidationError('Choose the group discussion for this task');
      if (data.schedule) throw new ValidationError('A group discussion task is assigned right away; the group has its own schedule');
      discussionGroup = await require('./groupDiscussionService').groupForTask(discussionGroupId, clanId);
    }

    // Interview tasks carry a kit + options (retake / camera / AI / timing) under
    // `data.interview`. Fail fast BEFORE we create any rows so a bad kit can't
    // leave an orphan task behind. We also derive the time estimate from the kit's
    // own timing (per-question limits or a total timer) rather than a flat guess.
    const interviewOpts = type === 'interview' ? (data.interview || {}) : null;
    let interviewEstimateHours = null;
    if (interviewOpts) {
      if (!interviewOpts.kitId) throw new ValidationError('An interview task needs an interview kit');
      const kit = await models.InterviewKit.findByPk(interviewOpts.kitId, {
        include: [{ model: models.InterviewQuestion, as: 'questions', attributes: ['timeLimitSeconds'] }],
      });
      const kitQuestions = kit?.questions || [];
      if (!kit || kitQuestions.length === 0) throw new ValidationError('That interview kit has no questions yet');
      if (kit.status !== 'published') throw new ValidationError('Publish this interview kit before assigning or scheduling it');
      const timingMode = interviewOpts.timingMode || kit.timingMode;
      const seconds = timingMode === 'total'
        ? (Number(interviewOpts.totalSeconds || kit.totalSeconds) || 0)
        : kitQuestions.reduce((s, q) => s + (Number(q.timeLimitSeconds) || 0), 0);
      // INTEGER hours, floored at 1 so a short interview never reads "0h".
      interviewEstimateHours = Math.max(1, Math.round(seconds / 3600));
    }
    // Quiz tasks carry a kit + options (evaluation mode / retake / timer…) under
    // `data.quiz`. Same fail-fast + kit-derived estimate as interviews.
    const quizOpts = type === 'quiz' ? (data.quiz || {}) : null;
    let quizEstimateHours = null;
    if (quizOpts) {
      if (!quizOpts.kitId) throw new ValidationError('A quiz task needs a quiz kit');
      const kit = await models.QuizKit.findByPk(quizOpts.kitId, {
        include: [{ model: models.QuizQuestion, as: 'questions', attributes: ['id'] }],
      });
      const kitQuestions = kit?.questions || [];
      if (!kit || kitQuestions.length === 0) throw new ValidationError('That quiz has no questions yet');
      if (kit.status !== 'published') throw new ValidationError('Publish this quiz before assigning or scheduling it');
      const seconds = Number(quizOpts.timeLimitSeconds || kit.timeLimitSeconds) || (kitQuestions.length * 45);
      quizEstimateHours = Math.max(1, Math.round(seconds / 3600));
    }
    // Course tasks carry a provider course id under `data.course`. Assigning one
    // enrolls the mentee on the provider, so it is resolved (and seats checked)
    // BEFORE any rows exist, and it cannot be deferred to a schedule.
    let coursePrepared = null;
    if (type === 'course') {
      if (roadmapTaskId) throw new ValidationError('A course is assigned as its own task, not as a roadmap step');
      if (data.schedule) throw new ValidationError('Courses are assigned right away. They cannot be scheduled');
      // Some modules of the course (week 5's part), or the whole course when none are picked.
      const moduleKeys = Array.isArray(data.course?.moduleKeys) ? data.course.moduleKeys : [];
      const moduleScope = await courseService.resolveScope(data.course?.courseId, moduleKeys);
      // Assigning a course the mentee already finished is allowed only on
      // purpose: the drawer shows the status, asks, and then sends `force`.
      const force = data.course?.force === true;
      if (!data.course?.assignmentId) {
        /*
         * One action, in a safe order: take the seat on Edorax FIRST, then
         * create the task on that enrollment. Edorax refusing or being down
         * leaves nothing in Pathment; the task failing gives the seat back.
         * Either way the error says exactly what state things were left in.
         * Another part of a course the mentee already has shares their seat.
         */
        const seat = await courseService.enrollAhead(data.course?.courseId, menteeId, mentorId, { moduleScope, force, clanId });
        try {
          return await this.createCustomTask({ ...data, course: { courseId: seat.courseId, assignmentId: seat.assignmentId, moduleKeys, force } }, mentorId);
        } catch (error) {
          const released = await courseService.releaseAhead(seat).then(() => true).catch((releaseError) => {
            logger.error('Could not release an Edorax seat after a failed course assignment', { menteeId, message: releaseError.message });
            return false;
          });
          throw courseService.assignFailed(error, released, { shared: seat.shared === true });
        }
      }
      // Enrolled ahead (the seat above, or an older client's "Enroll"): confirm it.
      coursePrepared = await courseService.prepareEnrolled(data.course.courseId, data.course.assignmentId, menteeId, { moduleScope, force, clanId });
    }
    if (data.schedule) {
      return require('./customTaskScheduleService').create({ ...data, enrollmentId }, mentorId, clanId);
    }
    // Sensible per-difficulty estimate for non-interview custom tasks (was a flat 5h).
    const EST_HOURS_BY_DIFFICULTY = { easy: 2, medium: 4, hard: 8, expert: 12 };

    let roadmapTask;

    // If roadmapTaskId provided, use existing roadmap task
    if (roadmapTaskId) {
      roadmapTask = await models.RoadmapTask.findByPk(roadmapTaskId);
      if (!roadmapTask) {
        throw new NotFoundError('Roadmap task not found');
      }
    } else {
      // Create custom roadmap task (not part of any roadmap - a one-off).
      roadmapTask = await models.RoadmapTask.create({
        title: title || coursePrepared?.course.title,
        description: description || coursePrepared?.course.description || 'No description provided',
        type: type || 'custom',
        difficulty: difficulty || 'medium',
        taskOrder: 0,
        deliverable: deliverable || (coursePrepared ? 'Finish the course on Edorax' : 'Complete the assigned task'),
        acceptanceCriteria: acceptanceCriteria || [],
        estimatedHours: type === 'interview'
          ? (interviewEstimateHours || 1)
          : type === 'quiz'
            ? (quizEstimateHours || 1)
            : (EST_HOURS_BY_DIFFICULTY[difficulty || 'medium'] || 4),
        isMandatory: false,
        isCustomTask: true,
        // Mentor may pass pointsBase; otherwise standard by difficulty.
        pointsBase: Number.isFinite(Number(pointsBase)) && Number(pointsBase) > 0
          ? Math.min(200, Math.round(Number(pointsBase)))
          : pointsForDifficulty(difficulty || 'medium'),
        openSourceOrgIds: orgIds,
        talkIds: resolvedTalkIds
      });

      // Attach any learning resources (links) to the one-off task.
      const resRows = normalizeResources(resources);
      if (resRows.length) {
        await models.TaskResource.bulkCreate(resRows.map((r) => ({ ...r, roadmapTaskId: roadmapTask.id })));
      }
    }

    // Anchor the deadline to END OF DAY in the mentee's timezone. The client sends
    // a date-only value (YYYY-MM-DD), so "today" means their whole day — never an
    // instant that's already overdue or that drifts a calendar day across zones.
    const defaultDueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    let resolvedDueDate = await this._resolveDueDate(menteeId, dueDate || defaultDueDate);
    // A deadline never falls before its discussion is over. The drawer stops an
    // earlier pick by the mentor's calendar day; this is moved, not refused, as
    // that same day can end sooner in the mentee's timezone.
    if (discussionGroup) {
      const { opensAt, closesAt } = require('../utils/discussionWindow').discussionWindow(discussionGroup);
      const earliest = closesAt || opensAt;
      if (earliest && resolvedDueDate < new Date(earliest)) resolvedDueDate = new Date(earliest);
    }

    const resolvedPointsBase = Number.isFinite(Number(pointsBase)) && Number(pointsBase) > 0
      ? Math.min(200, Math.round(Number(pointsBase)))
      : (roadmapTask.pointsBase ?? pointsForDifficulty(difficulty || roadmapTask.difficulty || 'medium'));

    // Create assigned task
    const assignedTask = await models.AssignedTask.create({
      // A course enrolled ahead of the task: the task takes the enrollment's id.
      ...(coursePrepared?.enrolled ? { id: coursePrepared.enrolled.assignmentId } : {}),
      roadmapTaskId: roadmapTask.id,
      menteeId,
      mentorId,
      enrollmentId,
      clanId,
      status: 'assigned',
      dueDate: resolvedDueDate,
      pointsBase: resolvedPointsBase,
      isCustomTask: roadmapTaskId ? false : true, // Roadmap tasks are not custom
      trackId: trackId || null,
      scheduleSlotId: scheduleSlotId || null,
      occurrenceDate: occurrenceDate || null,
      openSourceOrgIds: orgIds,
      talkIds: resolvedTalkIds,
      discussionGroupId: discussionGroup?.id || null,
      // Shown and completable, but kept out of the progress bar.
      isOptional: data.isOptional === true
    });

    // The task and the group must agree: somebody removed earlier comes back.
    if (discussionGroup) {
      await require('./groupDiscussionService').seatForTask(discussionGroup, menteeId);
    }

    // Enroll on the provider. The task only exists if the enrollment does: a
    // refusal (no seats, expired, enrolled elsewhere…) removes the rows again.
    if (coursePrepared) {
      try {
        await courseService.enrollForTask(assignedTask, coursePrepared);
      } catch (error) {
        await assignedTask.destroy();
        await models.RoadmapTask.destroy({ where: { id: roadmapTask.id } });
        throw error;
      }
    }

    // Link the interview kit + snapshot the per-assignment options.
    if (interviewOpts) {
      await interviewKitService.createAssignmentForTask({
        assignedTaskId: assignedTask.id,
        kitId: interviewOpts.kitId,
        options: interviewOpts,
      });
    }

    // Link the quiz kit + snapshot the per-assignment options (evaluation mode etc.).
    if (quizOpts) {
      await quizKitService.createAssignmentForTask({
        assignedTaskId: assignedTask.id,
        kitId: quizOpts.kitId,
        options: quizOpts,
      });
    }

    await this.updateEnrollmentTaskStats(enrollmentId);

    const fullTask = await this.getAssignedTaskById(assignedTask.id);

    const mentorUser = await models.User.findByPk(mentorId, { attributes: ['firstName', 'lastName'] });
    const mentorName = mentorUser ? `${mentorUser.firstName} ${mentorUser.lastName}`.trim() : 'Your mentor';
    const mentorFirst = mentorUser?.firstName || 'Your mentor';
    const taskTitle = fullTask.roadmapTask?.title || 'a new task';
    // Format the deadline in the MENTEE's timezone so the notification's calendar
    // day matches what they see on the task card (not the server's UTC day).
    const menteeSettings = await models.UserSettings.findOne({ where: { userId: fullTask.menteeId }, attributes: ['timezone'] });
    const menteeTz = menteeSettings?.timezone || 'UTC';
    const dueStr = fullTask.dueDate
      ? new Date(fullTask.dueDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: menteeTz })
      : null;

    if (!data.skipNotification) {
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.TASK_ASSIGNED,
        recipients: [{ userId: fullTask.menteeId }],
        payload: {
          title: `${mentorFirst} assigned you a task`,
          message: `“${taskTitle}” is now on your list${dueStr ? ` · due ${dueStr}` : ''}. Open it to get started.`,
          actionUrl: `/mentee/tasks/${fullTask.id}`,
          actionLabel: 'Open task',
          relatedEntityType: 'assigned_task',
          relatedEntityId: fullTask.id,
          clanId: fullTask.clanId || null,
          emailSubject: `New task from ${mentorName}: ${taskTitle}`
        },
        dedupe: {
          relatedEntityType: 'task_assigned',
          relatedEntityId: fullTask.id
        }
      });
    }

    return fullTask;
  }

  /**
   * Is `mentorId` responsible for `menteeId`? True if an active 1:1 match exists,
   * or they share an active clan where the user is lead/co/core mentor and the
   * mentee is an active 'mentee' member (the clan-based model).
   */
  async _isMentorForMentee(mentorId, menteeId) {
    // Nobody mentors themselves. A co-mentor of the clan they also learn in
    // matches every clan check below, which would let them assign (and then
    // review) their own work.
    if (mentorId === menteeId) return false;

    const match = await models.MentorMenteeMatch.findOne({
      where: { mentorId, menteeId, status: 'active' }
    });
    if (match) return true;

    // Every clan they mentor, from any source — a team membership, an IAM grant,
    // or accepted cross-clan cover. The old membership-only lookup silently
    // refused task assignment to co-mentors granted through Roles & Access.
    const clanIds = await authzService.mentoredClanIds(mentorId);
    if (!clanIds.length) return false;

    const menteeMembership = await models.ClanMembership.findOne({
      where: { userId: menteeId, status: 'active', role: 'mentee', clanId: { [Op.in]: clanIds } }
    });
    return Boolean(menteeMembership);
  }

  /** Active enrollment for a mentee (for assign flows that only know the mentee). */
  async _activeEnrollmentForMentee(menteeId) {
    const ACTIVE = ['active', 'matched', 'approved', 'pending_completion', 'level_completed'];
    const enrollments = await models.Enrollment.findAll({ where: { menteeId } });
    return enrollments.find((e) => ACTIVE.includes(e.status))
      || [...enrollments].sort((a, b) => new Date(b.enrolledAt || 0) - new Date(a.enrolledAt || 0))[0]
      || null;
  }

  /**
   * Assign one custom task to many mentees. Per-mentee enrollment is resolved
   * server-side; failures are collected, not fatal (one bad mentee won't sink
   * the batch). Returns { results: [{ menteeId, ok, error? }], assigned }.
   */
  async bulkCreateCustomTasks(data, mentorId) {
    const { menteeIds, ...taskFields } = data;
    if (!Array.isArray(menteeIds) || !menteeIds.length) {
      throw new ValidationError('menteeIds is required');
    }
    const results = [];
    let frozenError = null;
    // Courses enrolled ahead of assigning carry one enrollment id per mentee.
    // The module choice applies to everyone in the batch either way.
    const courseFor = (menteeId) => (taskFields.course?.assignmentIds
      ? { course: { courseId: taskFields.course.courseId, assignmentId: taskFields.course.assignmentIds[menteeId], moduleKeys: taskFields.course.moduleKeys, force: taskFields.course.force === true } }
      : {});
    for (const menteeId of menteeIds) {
      try {
        await this.createCustomTask({ ...taskFields, ...courseFor(menteeId), menteeId }, mentorId);
        results.push({ menteeId, ok: true });
      } catch (err) {
        if (err.code === 'CLAN_FROZEN') frozenError = frozenError || err;
        results.push({ menteeId, ok: false, error: err.message, code: err.code || null });
      }
    }
    if (frozenError && results.every((row) => row.code === 'CLAN_FROZEN')) throw frozenError;
    return { results, assigned: results.filter((r) => r.ok).length };
  }

  /**
   * Lightweight task read for the mentor's mentee-profile view — just the
   * columns the profile renders (no submissions/feedback/track enrichment).
   * Kept separate from getMenteeTasks so that heavy consumer isn't penalised
   * by this view, and vice-versa.
   */
  async listMenteeProfileTasks(menteeId, clanId = null) {
    const where = { menteeId };
    if (clanId) {
      const rows = await listMenteeClans(menteeId);
      Object.assign(where, clanScopedWhere({}, clanId, rows.length));
    }
    return models.AssignedTask.findAll({
      where,
      attributes: ['id', 'status', 'dueDate', 'submittedAt', 'completedAt', 'isLate', 'finalRating', 'enrollmentId', 'clanId', 'typeOverride', 'titleOverride'],
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title', 'type'] }],
      order: [['dueDate', 'ASC']]
    });
  }

  /**
   * Get tasks for a mentee
   */
  async getMenteeTasks(menteeId, filters = {}) {
    const clanId = await resolveMenteeClanId(menteeId, filters.clanId, { actorId: filters.actorId });
    const memberships = await listMenteeClans(menteeId);
    const where = clanScopedWhere({ menteeId }, clanId, memberships.length);

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.enrollmentId) {
      where.enrollmentId = filters.enrollmentId;
    }

    if (filters.isCustomTask !== undefined) {
      where.isCustomTask = filters.isCustomTask;
    }

    const rows = await models.AssignedTask.findAll({
      where,
      include: [
        {
          model: models.RoadmapTask,
          as: 'roadmapTask',
          include: [{ model: models.Roadmap, as: 'roadmap', attributes: ['id', 'name'] }]
        },
        {
          model: models.User,
          as: 'mentor',
          attributes: ['id', 'firstName', 'lastName', 'email']
        },
        {
          model: models.Enrollment,
          as: 'enrollment',
          include: [
            { model: models.Program, as: 'program' }
          ]
        },
        {
          model: models.TaskSubmission,
          as: 'submissions',
          separate: true,
          order: [['version', 'DESC']],
          limit: 1,
          // Feedback (notes/rating) + extension fields live on the submission;
          // the cohort-review screen reads them, so include them here too.
          include: [
            {
              model: models.TaskFeedback,
              as: 'feedback'
            }
          ]
        },
        {
          model: models.Track,
          as: 'track',
          attributes: ['id', 'name', 'color']
        }
      ],
      order: [
        ['dueDate', 'ASC'],
        ['assignedAt', 'DESC']
      ]
    });
    const tasks = rows.map(applyTaskOverrides);
    if (models.OpenSourceOrg) {
      const allOrgIds = [...new Set(tasks.flatMap((t) => t.openSourceOrgIds || []))];
      if (allOrgIds.length > 0) {
        const orgs = await models.OpenSourceOrg.findAll({ where: { id: allOrgIds } });
        const orgMap = new Map(orgs.map((o) => [o.id, o.toJSON ? o.toJSON() : o]));
        for (const t of tasks) {
          t.openSourceOrgs = (t.openSourceOrgIds || []).map((id) => orgMap.get(id)).filter(Boolean);
        }
      }
    }
    if (models.Talk) {
      const allTalkIds = [...new Set(tasks.flatMap((t) => t.talkIds || []))];
      if (allTalkIds.length > 0) {
        const talks = await models.Talk.findAll({ where: { id: allTalkIds } });
        const talkMap = new Map(talks.map((tk) => [tk.id, tk.toJSON ? tk.toJSON() : tk]));
        for (const t of tasks) {
          t.talks = (t.talkIds || []).map((id) => talkMap.get(id)).filter(Boolean);
        }
      }
    }
    return tasks;
  }

  /**
   * Get tasks for a mentor (to review)
   */
  async getMentorTasks(mentorId, filters = {}) {
    const where = { mentorId };

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.enrollmentId) {
      where.enrollmentId = filters.enrollmentId;
    }

    if (filters.menteeId) {
      where.menteeId = filters.menteeId;
    }

    // For pending review, get submitted tasks
    if (filters.pendingReview) {
      where.status = 'submitted';
    }

    const rows = await models.AssignedTask.findAll({
      where,
      include: [
        {
          model: models.RoadmapTask,
          as: 'roadmapTask',
          include: [{ model: models.Roadmap, as: 'roadmap', attributes: ['id', 'name'] }]
        },
        {
          model: models.User,
          as: 'mentee',
          attributes: ['id', 'firstName', 'lastName', 'email']
        },
        {
          model: models.Enrollment,
          as: 'enrollment',
          include: [
            { model: models.Program, as: 'program' }
          ]
        },
        {
          model: models.TaskSubmission,
          as: 'submissions',
          separate: true,
          order: [['version', 'DESC']],
          limit: 1,
          include: [
            {
              model: models.TaskFeedback,
              as: 'feedback'
            }
          ]
        }
      ],
      order: [
        ['submittedAt', 'DESC'],
        ['dueDate', 'ASC']
      ]
    });
    const tasks = rows.map(applyTaskOverrides);
    if (models.OpenSourceOrg) {
      const allOrgIds = [...new Set(tasks.flatMap((t) => t.openSourceOrgIds || []))];
      if (allOrgIds.length > 0) {
        const orgs = await models.OpenSourceOrg.findAll({ where: { id: allOrgIds } });
        const orgMap = new Map(orgs.map((o) => [o.id, o.toJSON ? o.toJSON() : o]));
        for (const t of tasks) {
          t.openSourceOrgs = (t.openSourceOrgIds || []).map((id) => orgMap.get(id)).filter(Boolean);
        }
      }
    }
    if (models.Talk) {
      const allTalkIds = [...new Set(tasks.flatMap((t) => t.talkIds || []))];
      if (allTalkIds.length > 0) {
        const talks = await models.Talk.findAll({ where: { id: allTalkIds } });
        const talkMap = new Map(talks.map((tk) => [tk.id, tk.toJSON ? tk.toJSON() : tk]));
        for (const t of tasks) {
          t.talks = (t.talkIds || []).map((id) => talkMap.get(id)).filter(Boolean);
        }
      }
    }
    return tasks;
  }

  /**
   * Get single assigned task by ID
   */
  async getAssignedTaskById(taskId) {
    const task = await models.AssignedTask.findByPk(taskId, {
      include: [
        {
          model: models.RoadmapTask,
          as: 'roadmapTask',
          include: [
            {
              model: models.TaskResource,
              as: 'resources'
            },
            { model: models.Roadmap, as: 'roadmap', attributes: ['id', 'name'] }
          ]
        },
        {
          model: models.User,
          as: 'mentee',
          attributes: ['id', 'firstName', 'lastName', 'email']
        },
        {
          model: models.User,
          as: 'mentor',
          attributes: ['id', 'firstName', 'lastName', 'email']
        },
        {
          model: models.Enrollment,
          as: 'enrollment',
          include: [
            { model: models.Program, as: 'program' }
          ]
        },
        {
          model: models.TaskSubmission,
          as: 'submissions',
          separate: true,
          order: [['version', 'DESC']],
          include: [
            {
              model: models.TaskFeedback,
              as: 'feedback',
              include: [
                {
                  model: models.User,
                  as: 'mentor',
                  attributes: ['id', 'firstName', 'lastName']
                }
              ]
            },
            {
              model: models.TaskSubmissionFile,
              as: 'files'
            }
          ]
        }
      ]
    });

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    const res = applyTaskOverrides(task);
    if (models.OpenSourceOrg && Array.isArray(res.openSourceOrgIds) && res.openSourceOrgIds.length > 0) {
      const orgRows = await models.OpenSourceOrg.findAll({ where: { id: res.openSourceOrgIds } });
      res.openSourceOrgs = orgRows.map((o) => (o.toJSON ? o.toJSON() : o));
    } else {
      res.openSourceOrgs = [];
    }
    if (models.Talk && Array.isArray(res.talkIds) && res.talkIds.length > 0) {
      const talkRows = await models.Talk.findAll({ where: { id: res.talkIds } });
      // In the order they were picked, which for a playlist is the series' order.
      const talkById = new Map(talkRows.map((o) => [o.id, o.toJSON ? o.toJSON() : o]));
      res.talks = res.talkIds.map((id) => talkById.get(id)).filter(Boolean);
    } else {
      res.talks = [];
    }
    res.discussionGroup = null;
    if (res.discussionGroupId) {
      const group = await models.DiscussionGroup.findByPk(res.discussionGroupId, {
        include: [{ model: models.DiscussionScenario, as: 'scenario', attributes: ['title', 'prompt'] }],
      });
      if (group) {
        res.discussionGroup = {
          id: group.id,
          name: group.name,
          scenario: group.scenario ? { title: group.scenario.title, prompt: group.scenario.prompt } : null,
          ...require('../utils/discussionWindow').discussionWindow(group),
        };
      }
    }
    if (models.InterviewAssignment) {
      const ia = await models.InterviewAssignment.findOne({
        where: { assignedTaskId: task.id },
        attributes: ['id', 'kitId', 'timingMode', 'totalSeconds', 'allowRetake', 'cameraRequired', 'aiGradingEnabled'],
      });
      if (ia) {
        res.interviewAssignment = ia.toJSON ? ia.toJSON() : ia;
      }
    }
    res.schedule = await require('./taskEditScheduleService').read(task);
    return res;
  }

  /**
   * Submit task
   */
  async submitTask(taskId, menteeId, submissionData) {
    const task = await models.AssignedTask.findByPk(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }
    await clanLifecycleService.assertTaskWritable(task);

    if (task.menteeId !== menteeId) {
      throw new ForbiddenError('This task is not assigned to you');
    }

    if (task.status === 'completed') {
      throw new ValidationError('Task is already completed');
    }

    // Create submission
    const version = task.currentSubmissionVersion + 1;
    const submission = await models.TaskSubmission.create({
      assignedTaskId: taskId,
      version,
      submissionText: submissionData.submissionText,
      submissionUrls: toStringList(submissionData.submissionUrls)
    });

    // Update task status
    const taskUpdate = {
      status: 'submitted',
      submittedAt: new Date(),
      currentSubmissionVersion: version,
      startedAt: task.startedAt || new Date(),
      isLate: task.dueDate && new Date() > new Date(task.dueDate)
    };

    // Accumulate self-reported work hours across resubmissions
    if (submissionData.timeSpentHours && Number(submissionData.timeSpentHours) > 0) {
      const existing = parseFloat(task.timeSpentHours) || 0;
      taskUpdate.timeSpentHours = existing + Number(submissionData.timeSpentHours);
    }

    await task.update(taskUpdate);

    return this.getAssignedTaskById(taskId);
  }

  /**
   * Review task submission
   */
  async reviewTask(taskId, mentorId, reviewData) {
    const task = await models.AssignedTask.findByPk(taskId, {
      include: [
        {
          model: models.TaskSubmission,
          as: 'submissions',
          order: [['version', 'DESC']],
          limit: 1
        }
      ]
    });

    if (!task) {
      throw new NotFoundError('Task not found');
    }
    await clanLifecycleService.assertTaskWritable(task);

    if (!(await authzService.canActOnTask(mentorId, task, PERMISSIONS.TASK_REVIEW))) {
      throw new ForbiddenError('You do not have permission to review this task');
    }

    if (task.status !== 'submitted') {
      throw new ValidationError('Task is not in submitted state');
    }

    const latestSubmission = task.submissions[0];
    if (!latestSubmission) {
      throw new ValidationError('No submission found');
    }

    const { rating, feedback, status, pointsAwarded } = reviewData;

    // Create feedback
    await models.TaskFeedback.create({
      assignedTaskId: taskId,
      submissionId: latestSubmission.id,
      reviewerId: mentorId,
      rating: rating || 0,
      comments: feedback,
      feedbackType: status === 'completed' ? 'approval' : 'revision',
      isPositive: status === 'completed'
    });

    // Update submission
    await latestSubmission.update({
      reviewedAt: new Date()
    });

    // Update task
    const updateData = {
      status,
      finalRating: rating
    };

    if (status === 'completed') {
      updateData.completedAt = new Date();
      // Standard points by difficulty (not chosen by the mentor).
      updateData.pointsAwarded = pointsForDifficulty(task.roadmapTask?.difficulty);
    } else if (status === 'revision_needed') {
      updateData.revisionCount = task.revisionCount + 1;
    }

    await task.update(updateData);

    // Update enrollment stats
    await this.updateEnrollmentTaskStats(task.enrollmentId);

    return this.getAssignedTaskById(taskId);
  }

  /**
   * Update task status (start, cancel, etc.)
   */
  async updateTaskStatus(taskId, userId, userRole, status) {
    const task = await models.AssignedTask.findByPk(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }
    await clanLifecycleService.assertTaskWritable(task);

    // Permissions (derived, not base-role): the mentee may drive their own task;
    // anyone else must be able to manage it (lead/co-mentor of the clan, admin,
    // or the assigning mentor). Keyed off capability, so a mentee-based co-mentor
    // is allowed and a co-mentor with the permission revoked is not.
    const isOwnerMentee = task.menteeId === userId;
    const canManage = await authzService.canActOnTask(userId, task, [PERMISSIONS.TASK_REVIEW, PERMISSIONS.TASK_ASSIGN]);

    if (!isOwnerMentee && !canManage) {
      throw new ForbiddenError('Not authorized');
    }

    const validStatuses = ['not_started', 'assigned', 'in_progress', 'submitted', 'revision_needed', 'completed', 'cancelled'];
    if (!validStatuses.includes(status)) {
      throw new ValidationError('Invalid status');
    }

    // A mentee drives their own task forward. They do not grade it.
    //
    // Being the owner was the whole check, so a mentee could PATCH their own
    // task straight to 'completed' and mark their own work approved: no
    // submission, no review, no mentor. It counted towards their progress and
    // towards the roadmap completion that makes an enrollment ready for
    // sign-off. Starting is the one transition that is genuinely theirs, and
    // everything after it is either decided by somebody else or reached by
    // sending work.
    if (!canManage && !MENTEE_SETTABLE_STATUSES.includes(status)) {
      throw new ForbiddenError('Only your mentor can move a task to that state');
    }

    const updateData = { status };

    if (status === 'in_progress' && !task.startedAt) {
      updateData.startedAt = new Date();
    }

    await task.update(updateData);

    return this.getAssignedTaskById(taskId);
  }

  /**
   * Has the mentee finished the program's ROADMAP(s)? This — not "every assigned
   * task is done" — is what makes an enrollment ready for completion sign-off.
   *
   * A mentee is auto-nominated for completion when the linear roadmap they're
   * working through is finished. RoadmapProgress.completed flips true the moment
   * the LAST roadmap step is approved (see linearRoadmapService.advanceOnApproval),
   * which is the same thing as "all roadmap tasks completed" — so it covers both
   * nomination scenarios. We require at least one tracked program roadmap and that
   * ALL of them are completed, so a mid-chain roadmap (a next one auto-assigned)
   * keeps the enrollment active.
   *
   * Custom one-off tasks have no roadmap (roadmapId is null) and therefore never
   * trigger this. That's the fix for the bug where assigning a single custom task
   * and approving it read 100% and prematurely flagged the whole program complete.
   * A mentor signs off a custom-only / ahead-of-schedule path manually instead
   * (the "Complete level" button → requestCompletion / approveCompletion).
   */
  async _isProgramRoadmapComplete(enrollment) {
    if (!enrollment) return false;
    const progresses = await models.RoadmapProgress.findAll({
      where: { menteeId: enrollment.menteeId },
      include: [{ model: models.Roadmap, as: 'roadmap', attributes: ['programId'], required: true }]
    });
    const programProgresses = progresses.filter(
      (p) => p.roadmap && p.roadmap.programId === enrollment.programId
    );
    if (!programProgresses.length) return false;
    return programProgresses.every((p) => p.completed === true);
  }

  /**
   * Update enrollment task statistics.
   * tasksCompleted/tasksTotal/overallProgressPercentage track the mentee's
   * assigned workload (the progress bar). Completion sign-off, however, is gated
   * on finishing the program ROADMAP (see _isProgramRoadmapComplete) — NOT on the
   * assigned-task ratio — so a lone custom task can't prematurely flag the program
   * as complete. Flags the enrollment ready for the mentor's sign-off when done.
   */
  async updateEnrollmentTaskStats(enrollmentId) {
    if (!enrollmentId) return;
    // Load enrollment to know which program we're in
    const enrollment = await models.Enrollment.findByPk(enrollmentId);
    if (!enrollment) return null;
    const program = await models.Program.findByPk(enrollment.programId);
    if (program?.closedAt) return enrollment;

    // Progress is measured against the mentee's ACTUAL workload - every
    // non-cancelled task assigned to this enrollment - and completed is the done
    // subset of that SAME set. This keeps completed ⊆ total, so the bar can never
    // read 100% while real tasks are still outstanding (the old base-roadmap +
    // custom heuristic undercounted tasks assigned from non-base/local roadmaps,
    // which falsely hit 100% and prematurely triggered completion).
    const assignedTasks = await models.AssignedTask.findAll({
      // Standing-clan tasks never carry enrollment_id, so they cannot appear here.
      // Keep this filter as enrollmentId only so existing cohort progress is unchanged.
      where: { enrollmentId },
      // Difficulty is needed to weight the bar. Without it, progress counts
      // rows, and a five minute task moves it as far as a week of work.
      include: [{
        model: models.RoadmapTask,
        as: 'roadmapTask',
        attributes: ['difficulty'],
        required: false
      }]
    });
    const liveTasks = assignedTasks.filter(t => t.status !== 'cancelled');
    // Optional work is shown and can be done, but is not part of what the
    // mentee must finish: it never moves the bar or the task counts. Points
    // and ratings from it still count, because the work was really done.
    const requiredTasks = liveTasks.filter(t => t.isOptional !== true);

    const tasksTotal = requiredTasks.length;
    const tasksCompleted = requiredTasks.filter(t => t.status === 'completed').length;

    const totalPointsEarned = liveTasks
      .filter(t => t.status === 'completed')
      .reduce((sum, t) => sum + (t.pointsAwarded || 0), 0);

    const ratings = liveTasks
      .filter(t => t.finalRating !== null)
      .map(t => parseFloat(t.finalRating));

    const avgTaskRating = ratings.length > 0
      ? ratings.reduce((sum, r) => sum + r, 0) / ratings.length
      : null;

    // Progress is WEIGHTED BY DIFFICULTY, not a count of rows.
    //
    // Counting rows made every task worth the same, so somebody who cleared six
    // easy steps read as further along than somebody who finished the three
    // hardest ones. The bar is meant to say how much of the programme is behind
    // them, and those two are not the same amount of programme.
    //
    // Weights come from the same table the points do, so the bar and the score
    // can never disagree about what a hard task is worth.
    const weightOf = (t) => difficultyWeight(t.roadmapTask?.difficulty);
    const totalWeight = requiredTasks.reduce((sum, t) => sum + weightOf(t), 0);
    const completedWeight = requiredTasks
      .filter(t => t.status === 'completed')
      .reduce((sum, t) => sum + weightOf(t), 0);

    const overallProgressPercentage = totalWeight > 0
      ? Math.round((completedWeight / totalWeight) * 100)
      : 0;

    // Completion is the MENTOR's call, and it's gated on finishing the program
    // ROADMAP — not on "every assigned task is done". When the roadmap is complete
    // (its last step approved, or all steps completed) we don't silently complete:
    // we flag the enrollment as ready for sign-off ('pending_completion', marked
    // system-requested) so the mentor is prompted to confirm. If the roadmap is no
    // longer complete (e.g. a next roadmap got chained in), only the system-flagged
    // ones revert — a mentor's own manual nomination is left untouched.
    const roadmapComplete = await this._isProgramRoadmapComplete(enrollment);
    const currentEnrollment = await models.Enrollment.findByPk(enrollmentId);
    const current = currentEnrollment?.status;

    let statusUpdate = {};
    if (roadmapComplete) {
      if (current === 'active' || current === 'matched') {
        statusUpdate = {
          status: 'pending_completion',
          completionRequestedAt: new Date(),
          completionRequestedBy: null,
          completionRequestedByRole: 'system',
          completionRejectionReason: null
        };
      }
    } else if (current === 'pending_completion' && currentEnrollment?.completionRequestedByRole === 'system') {
      // Auto-flagged as ready, but the roadmap is no longer complete - send it back.
      statusUpdate = {
        status: 'active',
        completionRequestedAt: null,
        completionRequestedBy: null,
        completionRequestedByRole: null
      };
    }

    await models.Enrollment.update(
      {
        tasksCompleted,
        tasksTotal,
        totalPointsEarned,
        avgTaskRating,
        overallProgressPercentage,
        ...statusUpdate
      },
      { where: { id: enrollmentId } }
    );

    // Just flagged ready for sign-off → prompt the mentor(s) to confirm completion.
    // Fire-and-forget so task stats never fail on a notification hiccup.
    if (statusUpdate.status === 'pending_completion') {
      this._notifyMentorsReadyForSignoff(enrollment).catch((err) =>
        console.error('[Completion] sign-off prompt failed:', err.message)
      );
    }

    // Auto-advance week / level when the current week's tasks are all done
    if (!roadmapComplete) {
      await this._checkAndAdvanceProgress(enrollment, assignedTasks);
    }

    return {
      tasksCompleted,
      tasksTotal,
      totalPointsEarned,
      avgTaskRating,
      overallProgressPercentage
    };
  }

  /**
   * Notify the mentee's mentor(s) that an enrollment has all tasks done and is
   * ready for their completion sign-off. Resolves mentors via active 1:1 match
   * OR the mentee's active clan (lead/co/core mentors) - same union the
   * completion authorization uses. Mentee gets program + program name context.
   */
  async _notifyMentorsReadyForSignoff(enrollment) {
    const program = await models.Program.findByPk(enrollment.programId, { attributes: ['id', 'name'] });
    const programName = program?.name || 'the program';
    const mentee = await models.User.findByPk(enrollment.menteeId, { attributes: ['firstName', 'lastName'] });
    const menteeName = mentee ? `${mentee.firstName} ${mentee.lastName}`.trim() : 'Your mentee';

    const mentorIds = new Set();
    const matches = await models.MentorMenteeMatch.findAll({
      where: { enrollmentId: enrollment.id, status: 'active' },
      attributes: ['mentorId']
    });
    matches.forEach((m) => mentorIds.add(m.mentorId));

    const menteeClans = await models.ClanMembership.findAll({
      where: { userId: enrollment.menteeId, status: 'active', role: 'mentee' },
      include: [{ model: models.Clan, as: 'clan', attributes: ['programId'] }]
    });
    const clanIds = menteeClans
      .filter((m) => !m.clan || m.clan.programId === enrollment.programId)
      .map((m) => m.clanId);
    if (clanIds.length) {
      const mentors = await models.ClanMembership.findAll({
        where: { clanId: { [Op.in]: clanIds }, status: 'active', role: { [Op.in]: ['lead_mentor', 'co_mentor', 'core_team'] } },
        attributes: ['userId']
      });
      mentors.forEach((m) => mentorIds.add(m.userId));
    }

    if (!mentorIds.size) return;

    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.COMPLETION_READY_FOR_SIGNOFF,
      recipients: [...mentorIds].map((userId) => ({ userId })),
      payload: {
        title: 'Ready to complete',
        message: `${menteeName} has finished all tasks in "${programName}". Review and confirm program completion.`,
        actionUrl: `/mentor/mentees/${enrollment.menteeId}`,
        actionLabel: 'Review & confirm',
        relatedEntityType: 'enrollment',
        relatedEntityId: enrollment.id,
        emailSubject: 'Pathment: a mentee is ready to complete their program'
      },
      dedupe: {
        relatedEntityType: 'completion_signoff',
        relatedEntityId: enrollment.id
      }
    });
  }

  /**
   * Deprecated: week-based auto-advance was removed with the week curriculum.
   * Week/level progression is now mentor-driven (the mentor approves level
   * completion via the enrollment flow). Kept as a no-op for callers.
   */
  async _checkAndAdvanceProgress() {
    return;
  }

  /**
   * Get task statistics for mentor dashboard
   */
  async getMentorTaskStats(mentorId) {
    const allTasks = await models.AssignedTask.findAll({
      where: { mentorId }
    });

    const pendingReview = allTasks.filter(t => t.status === 'submitted').length;
    const completed = allTasks.filter(t => t.status === 'completed').length;
    const revisionNeeded = allTasks.filter(t => t.status === 'revision_needed').length;
    const active = allTasks.filter(t => ['assigned', 'in_progress'].includes(t.status)).length;

    // Get tasks reviewed today
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const reviewedToday = allTasks.filter(t =>
      t.completedAt && new Date(t.completedAt) >= today
    ).length;

    return {
      total: allTasks.length,
      pendingReview,
      reviewedToday,
      completed,
      revisionNeeded,
      active
    };
  }

  /**
   * Get task statistics for mentee dashboard
   */
  async getMenteeTaskStats(menteeId, enrollmentId, clanId = null) {
    const resolvedClanId = await resolveMenteeClanId(menteeId, clanId);
    const memberships = await listMenteeClans(menteeId);
    const where = clanScopedWhere({ menteeId }, resolvedClanId, memberships.length);
    if (enrollmentId) {
      where.enrollmentId = enrollmentId;
    }

    const allTasks = await models.AssignedTask.findAll({ where });

    const completed = allTasks.filter(t => t.status === 'completed').length;
    const inProgress = allTasks.filter(t => t.status === 'in_progress').length;
    const pending = allTasks.filter(t => t.status === 'assigned').length;
    const submitted = allTasks.filter(t => t.status === 'submitted').length;
    const revisionNeeded = allTasks.filter(t => t.status === 'revision_needed').length;

    // Count overdue tasks
    const now = new Date();
    const overdue = allTasks.filter(t =>
      t.dueDate &&
      new Date(t.dueDate) < now &&
      !['completed', 'submitted', 'cancelled'].includes(t.status)
    ).length;

    return {
      total: allTasks.filter(t => t.status !== 'cancelled').length, // cancelled don't count
      completed,
      inProgress,
      pending,
      submitted,
      revisionNeeded,
      overdue
    };
  }

  /**
   * Delete custom task (mentor only)
   */
  async deleteCustomTask(taskId, mentorId) {
    const task = await models.AssignedTask.findByPk(taskId, {
      include: [{ model: models.RoadmapTask, as: 'roadmapTask' }]
    });

    if (!task) {
      throw new NotFoundError('Task not found');
    }
    await clanLifecycleService.assertTaskWritable(task);

    if (!task.isCustomTask) {
      throw new ValidationError('Only custom tasks can be deleted');
    }

    if (!(await authzService.canActOnTask(mentorId, task, PERMISSIONS.TASK_ASSIGN))) {
      throw new ForbiddenError('You do not have permission to delete this task');
    }

    if (task.status === 'completed' || task.status === 'submitted') {
      throw new ValidationError('Cannot delete submitted or completed tasks');
    }

    const enrollmentId = task.enrollmentId;
    const roadmapTaskId = task.roadmapTaskId;

    // Course tasks hold a seat on the provider — release it first.
    await courseService.cancelForTask(task);

    // Delete assigned task
    await task.destroy();

    // Delete the custom roadmap task if no other assignments exist
    const otherAssignments = await models.AssignedTask.count({
      where: { roadmapTaskId }
    });

    if (otherAssignments === 0) {
      await models.RoadmapTask.destroy({ where: { id: roadmapTaskId } });
    }

    // Update enrollment stats
    await this.updateEnrollmentTaskStats(enrollmentId);

    return { message: 'Custom task deleted successfully' };
  }

  /**
   * Cancel a task (admin/mentor only)
   * Marks task as cancelled and records who cancelled it
   */
  /** Normalize a due-date input (ISO instant or YYYY-MM-DD → end-of-day in the
   *  mentee's timezone) into a real UTC instant. */
  async _resolveDueDate(menteeId, dueDate) {
    const dateOnly = String(dueDate).split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      const s = await models.UserSettings.findOne({ where: { userId: menteeId }, attributes: ['timezone'] });
      return endOfDayInZone(dateOnly, s?.timezone || 'UTC');
    }
    return new Date(dueDate);
  }

  /**
   * Mentor edits ONE mentee's assigned task: per-mentee overrides over the shared
   * roadmap step (title/description/deliverable/acceptance criteria/resources) +
   * a mentor note + due date. Passing null/'' for an override clears it (back to
   * the roadmap default). Authorization is enforced at the route (task.assign
   * scoped to the task's clan), so co-mentors/leads can edit too.
   */
  async updateAssignedTask(taskId, userId, userRole, data = {}) {
    const task = await models.AssignedTask.findByPk(taskId);
    if (!task) throw new NotFoundError('Task not found');
    await clanLifecycleService.assertTaskWritable(task);
    if (task.status === 'completed') throw new ValidationError('Cannot edit a completed task');

    if ('typeOverride' in data) {
      const editableTypes = ['reading', 'video', 'exercise', 'project', 'discussion', 'practical', 'assessment', 'custom', 'assignment'];
      const source = await models.RoadmapTask.findByPk(task.roadmapTaskId);
      const nextType = data.typeOverride == null ? source.type : data.typeOverride;
      const currentType = task.typeOverride || source.type;
      if (nextType !== currentType) {
        if (!['assigned', 'not_started', 'in_progress'].includes(task.status)) {
          throw new ValidationError('Task type can only change before submission');
        }
        if (!editableTypes.includes(nextType) || !editableTypes.includes(currentType)) {
          throw new ValidationError('Quizzes, interviews and open-source tasks require their dedicated assignment setup');
        }
        const submissions = await models.TaskSubmission.count({ where: { assignedTaskId: task.id } });
        if (submissions) throw new ValidationError('Cannot change the type of a task with submission history');
      }
      task.typeOverride = nextType === source.type ? null : nextType;
    }

    const overrideFields = ['titleOverride', 'descriptionOverride', 'deliverableOverride', 'acceptanceCriteriaOverride', 'resourcesOverride', 'mentorNote'];
    for (const f of overrideFields) {
      if (f in data) {
        const v = data[f];
        task[f] = (v === '' || v == null || (Array.isArray(v) && !v.length)) ? null : v;
      }
    }
    // Mentors may set/override the assignment's coin+XP value (capped). Approval
    // still awards at most this amount through the existing review flow.
    if ('pointsBase' in data && data.pointsBase != null && data.pointsBase !== '') {
      const n = Number(data.pointsBase);
      if (!Number.isFinite(n) || n < 0 || n > 200) {
        throw new ValidationError('Task value must be between 0 and 200');
      }
      task.pointsBase = Math.round(n);
    }
    if ('dueDate' in data && data.dueDate) {
      task.dueDate = await this._resolveDueDate(task.menteeId, data.dueDate);
    }
    await sequelize.transaction(async transaction => {
      if ('schedule' in data) await require('./taskEditScheduleService').save(task, data.schedule, userId, transaction);
      if ('interview' in data && models.InterviewAssignment) {
        if (!['assigned', 'not_started', 'in_progress'].includes(task.status)) {
          throw new ValidationError('Interview configuration can only change before submission');
        }
        const ia = await models.InterviewAssignment.findOne({ where: { assignedTaskId: task.id }, transaction });
        if (ia) {
          const patch = {};
          if ('totalSeconds' in data.interview) {
            const sec = data.interview.totalSeconds == null ? null : Math.max(60, Math.round(Number(data.interview.totalSeconds)));
            patch.totalSeconds = sec;
            if (sec) patch.timingMode = 'total';
          }
          if ('timingMode' in data.interview && ['per_question', 'total'].includes(data.interview.timingMode)) {
            patch.timingMode = data.interview.timingMode;
          }
          if (Object.keys(patch).length > 0) {
            await ia.update(patch, { transaction });
          }
        }
      }
      await task.save({ transaction });
    });
    return this.getAssignedTaskById(taskId);
  }

  /**
   * Reassign (reactivate) a cancelled task in place: clears the cancellation and
   * resets the lifecycle so the mentee gets it fresh. Combined with editing, the
   * mentor fixes whatever was wrong and re-assigns the same task.
   */
  async reactivateTask(taskId, userId, userRole, { dueDate } = {}) {
    const task = await models.AssignedTask.findByPk(taskId);
    if (!task) throw new NotFoundError('Task not found');
    await clanLifecycleService.assertTaskWritable(task);
    if (task.status !== 'cancelled') throw new ValidationError('Only a cancelled task can be reassigned');
    // Cancelling a course task released its enrollment; that cannot be undone in place.
    if (await courseService.enrollmentForTask(task.id)) {
      throw new ValidationError('A cancelled course cannot be reassigned. Assign the course again to create a new enrollment');
    }

    task.status = 'assigned';
    task.cancelledBy = null;
    task.cancelledAt = null;
    task.cancellationReason = null;
    task.assignedAt = new Date();
    task.startedAt = null;
    task.submittedAt = null;
    task.completedAt = null;
    if (dueDate) task.dueDate = await this._resolveDueDate(task.menteeId, dueDate);
    await task.save();
    await this.updateEnrollmentTaskStats(task.enrollmentId);
    return this.getAssignedTaskById(taskId);
  }

  async cancelTask(taskId, userId, userRole, reason = null) {
    const task = await models.AssignedTask.findByPk(taskId, {
      include: [
        { model: models.RoadmapTask, as: 'roadmapTask' },
        {
          model: models.Enrollment,
          as: 'enrollment',
          include: [
            { model: models.User, as: 'mentee' }
          ]
        }
      ]
    });

    if (!task) {
      throw new NotFoundError('Task not found');
    }
    await clanLifecycleService.assertTaskWritable(task);

    // Authorization (derived): admins, the assigning mentor, or a lead/co-mentor
    // of the mentee's clan who can review/assign there.
    if (!(await authzService.canActOnTask(userId, task, [PERMISSIONS.TASK_REVIEW, PERMISSIONS.TASK_ASSIGN]))) {
      throw new ForbiddenError('You do not have permission to cancel this task');
    }

    // Cannot cancel already completed tasks
    if (task.status === 'completed') {
      throw new ValidationError('Cannot cancel completed tasks');
    }

    // Course tasks hold a seat on the provider — release it first.
    await courseService.cancelForTask(task);

    // Update task status to cancelled
    task.status = 'cancelled';
    task.cancelledBy = userId;
    task.cancelledAt = new Date();
    task.cancellationReason = reason;
    await task.save();

    // Clean up any unsubmitted in-progress interview attempt
    if (models.InterviewSession) {
      await models.InterviewSession.destroy({
        where: { assignedTaskId: taskId, status: 'in_progress' }
      });
    }

    // Update enrollment stats
    await this.updateEnrollmentTaskStats(task.enrollmentId);

    return task;
  }

  /**
   * Mentor/admin sets a new deadline on an assigned task (e.g. "I want this in
   * 2 days"). Anchors a date-only value to END OF DAY in the mentee's timezone,
   * matching the extension flow, and re-evaluates lateness. Notifies the mentee.
   */
  async updateTaskDueDate(taskId, userId, userRole, dueDate) {
    const task = await models.AssignedTask.findByPk(taskId, {
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'] }]
    });
    if (!task) throw new NotFoundError('Task not found');
    await clanLifecycleService.assertTaskWritable(task);

    if (!(await authzService.canActOnTask(userId, task, PERMISSIONS.TASK_ASSIGN))) {
      throw new ForbiddenError('You do not have permission to change this task\'s deadline');
    }
    if (task.status === 'completed') throw new ValidationError('Cannot change the deadline of a completed task');
    if (!dueDate) throw new ValidationError('A due date is required');

    // Accept either a full ISO instant or a date-only string. Date-only is
    // anchored to the end of that day in the mentee's timezone (true UTC instant).
    let finalDueDate;
    const dateOnly = String(dueDate).split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      const menteeSettings = await models.UserSettings.findOne({
        where: { userId: task.menteeId }, attributes: ['timezone']
      });
      const menteeTz = menteeSettings?.timezone || 'UTC';
      finalDueDate = endOfDayInZone(dateOnly, menteeTz) || new Date(dueDate);
    } else {
      finalDueDate = new Date(dueDate);
    }
    if (Number.isNaN(new Date(finalDueDate).getTime())) throw new ValidationError('A valid due date is required');

    task.dueDate = finalDueDate;
    if (task.submittedAt) task.isLate = new Date(task.submittedAt) > new Date(finalDueDate);
    await task.save();

    const title = task.roadmapTask?.title || 'your task';
    const dueStr = new Date(finalDueDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.TASK_ASSIGNED,
      recipients: [{ userId: task.menteeId }],
      payload: {
        title: 'Task deadline updated',
        message: `The deadline for “${title}” is now ${dueStr}.`,
        actionUrl: `/mentee/tasks/${task.id}`,
        actionLabel: 'Open task',
        relatedEntityType: 'assigned_task',
        relatedEntityId: task.id,
      },
    }).catch((e) => console.error('[Task] due-date notification failed:', e.message));

    return task;
  }

  /**
   * Unassign (delete) an assigned task — for a mistaken assignment. Works for
   * BOTH roadmap-step and custom tasks (unlike deleteCustomTask). Refuses once
   * the mentee has submitted/completed work, so nothing real is lost. If it was
   * a one-off custom task with no other assignees, its RoadmapTask is cleaned up.
   */
  async unassignTask(taskId, userId, userRole) {
    const task = await models.AssignedTask.findByPk(taskId);
    if (!task) throw new NotFoundError('Task not found');
    await clanLifecycleService.assertTaskWritable(task);

    if (!(await authzService.canActOnTask(userId, task, PERMISSIONS.TASK_ASSIGN))) {
      throw new ForbiddenError('You do not have permission to unassign this task');
    }
    if (['submitted', 'completed'].includes(task.status)) {
      throw new ValidationError('This task has been submitted or completed. Cancel it instead of unassigning');
    }

    // Course tasks hold a seat on the provider — release it first.
    await courseService.cancelForTask(task);

    const { enrollmentId, roadmapTaskId, isCustomTask } = task;
    await task.destroy();

    // Custom one-off tasks own their RoadmapTask row; remove it when orphaned.
    if (isCustomTask && roadmapTaskId) {
      const others = await models.AssignedTask.count({ where: { roadmapTaskId } });
      if (others === 0) await models.RoadmapTask.destroy({ where: { id: roadmapTaskId } });
    }
    if (enrollmentId) await this.updateEnrollmentTaskStats(enrollmentId);

    return { message: 'Task unassigned' };
  }

  /**
   * Get roadmap tasks for a program (for mentors to view and assign).
   * If menteeId is provided, include assignment status for that mentee.
   */
  async getRoadmapTasks(programId, menteeId = null) {
    // Get the base roadmap for this program.
    const roadmap = await models.Roadmap.findOne({
      where: { programId, isBaseRoadmap: true }
    });

    if (!roadmap) {
      throw new NotFoundError('Roadmap not found for this program');
    }

    // Tasks link to the roadmap directly via roadmap_id (weeks were removed).
    const tasks = await models.RoadmapTask.findAll({
      where: { roadmapId: roadmap.id, isCustomTask: false },
      order: [['taskOrder', 'ASC']]
    });

    // Annotate each task with this mentee's assignment status, if asked.
    if (menteeId) {
      const assignedTasks = await models.AssignedTask.findAll({
        where: { menteeId, roadmapTaskId: { [Op.in]: tasks.map(t => t.id) } },
        attributes: ['id', 'status', 'submittedAt', 'completedAt', 'roadmapTaskId']
      });
      const assignedByTaskId = new Map(assignedTasks.map(at => [at.roadmapTaskId, at]));
      for (const task of tasks) {
        const assignedTask = assignedByTaskId.get(task.id);
        task.dataValues.assignmentStatus = assignedTask ? {
          isAssigned: true,
          taskId: assignedTask.id,
          status: assignedTask.status,
          submittedAt: assignedTask.submittedAt,
          completedAt: assignedTask.completedAt
        } : { isAssigned: false };
      }
    }

    // Preserve the consumer shape (roadmap.weeks[].tasks[]) with a single group.
    const result = roadmap.toJSON();
    result.weeks = [{ id: roadmap.id, weekNumber: 1, title: 'Roadmap', tasks: tasks.map((t) => t.toJSON ? t.toJSON() : t) }];
    return result;
  }
}

module.exports = new TaskService();
