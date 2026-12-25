const { Op, literal } = require('sequelize');
const { models, sequelize } = require('../db');
const authzService = require('./authzService');
const notificationOrchestrator = require('./notificationOrchestrator');
const taskService = require('./taskService');
const frictionService = require('./frictionService');
const insightService = require('./insightService');
const dailyLogService = require('./dailyLogService');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { PERMISSIONS: P } = require('../config/permissions');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const logger = require('../utils/logger');
const { resolveMenteeClanId } = require('./menteeClanScope');
const clanLifecycleService = require('./clanLifecycleService');
const { isNonProgrammeClan } = require('../config/clanKinds');
// gamificationService is required lazily below — a top-level require cycles
// cohortService → gamificationService → performanceService → cohortService and
// leaves cohortService as an empty export (preloadMenteeData is not a function).

/**
 * cohortService - assembles a mentor's cohort for the Cockpit on real data,
 * and computes the fairness signals (relativeProgress / momentum / risk) that
 * the new design leans on.
 *
 * FAIRNESS v2:
 *  - absoluteProgress is weighted by difficulty, so the bar says how much of the
 *    programme is behind somebody rather than how many rows they ticked.
 *  - relativeProgress = absoluteProgress + credit for days a mentor actually
 *    granted. Evidence only: the credit inferred from the occupation text, and
 *    the one for having open blockers, are both gone.
 *  - momentum from activity recency + recent completion trend (up/flat/down).
 *  - risk needs somebody to be BEHIND before silence escalates it. Being quiet
 *    while ahead is a note, not an alarm.
 */

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const daysSince = (date, referenceTime = Date.now()) => {
  if (!date) return Infinity;
  const d = new Date(date).getTime();
  if (Number.isNaN(d)) return Infinity;
  return Math.floor((referenceTime - d) / 86400000);
};
const initialsOf = (first, last) =>
  `${(first || '').charAt(0)}${(last || '').charAt(0)}`.toUpperCase() || '?';

// Enrollment statuses considered "current" for a mentee's primary card.
const ACTIVE_ENROLLMENT_STATUSES = [
  'active', 'matched', 'approved', 'pending_completion', 'level_completed'
];

class CohortService {
  async _assertMenteeClanWritable(menteeId, clanId = null, actorId = null) {
    const resolvedClanId = await resolveMenteeClanId(menteeId, clanId, { actorId });
    await clanLifecycleService.assertClanWritable(resolvedClanId);
    return resolvedClanId;
  }
  /** Resolve the distinct mentee userIds a mentor is responsible for. */
  /**
   * Clans a mentor runs (id → name) from ALL sources — membership, scoped role
   * grant, and cross-clan cover. Used everywhere the cohort is assembled, so a
   * co-mentor added via "Grant role" surfaces the same data as one added to the
   * clan directly.
   */
  async mentorClanMap(mentorId) {
    const clanIds = await authzService.mentoredClanIds(mentorId);
    if (!clanIds.length) return { clanIds: [], clanNameById: new Map() };
    const clans = await models.Clan.findAll({ where: { id: { [Op.in]: clanIds } }, attributes: ['id', 'name'] });
    return { clanIds, clanNameById: new Map(clans.map((c) => [c.id, c.name || 'Clan'])) };
  }

  /**
   * Mentees this mentor may VIEW. The permission filter is not optional: without
   * it the clan side falls through to `mentoredClanIds`, which ignores co-mentor
   * deny lists — so a co-mentor whose `mentee.view` was revoked still got those
   * mentees in the list and then 403'd on every one of them, because the detail
   * endpoints run the full `canViewMentee`. Passing the permission the view
   * renders keeps the list and the per-record check in agreement.
   *
   * Accepts a user object (cheaper - skips the hydration) or a bare id.
   */
  async resolveMenteeIds(mentorOrId, opts = {}) {
    return authzService.resolveMenteeIds(mentorOrId, {
      permission: P.MENTEE_VIEW,
      ...opts
    });
  }

  /** Active mentee userIds in ONE clan (cohort-review is now clan-scoped). */
  async resolveMenteeIdsForClan(clanId) {
    if (!clanId) return [];
    const memberships = await models.ClanMembership.findAll({
      where: { clanId, status: 'active', role: 'mentee' },
      attributes: ['userId'],
    });
    return [...new Set(memberships.map((m) => m.userId))];
  }

  /** Join date per mentee within ONE clan → Map(menteeId → Date). */
  async menteeJoinDatesForClan(clanId) {
    const map = new Map();
    if (!clanId) return map;
    const ms = await models.ClanMembership.findAll({
      where: { clanId, role: 'mentee' },
      attributes: ['userId', 'joinedAt'],
    });
    ms.forEach((m) => {
      if (!m.userId || !m.joinedAt) return;
      const dt = new Date(m.joinedAt);
      const cur = map.get(m.userId);
      if (!cur || dt < cur) map.set(m.userId, dt);
    });
    return map;
  }

  /**
   * Earliest date each mentee entered THIS mentor's world (clan membership or a
   * 1:1 match). Cohort-review sessions dated before a mentee's join date should
   * NOT list or count them — they couldn't have attended a meeting held before
   * they arrived. Returns Map(menteeId → Date).
   */
  async menteeJoinDates(mentorId) {
    const map = new Map();
    const add = (id, d) => {
      if (!id || !d) return;
      const dt = new Date(d);
      const cur = map.get(id);
      if (!cur || dt < cur) map.set(id, dt);
    };
    const { clanIds } = await this.mentorClanMap(mentorId);
    if (clanIds.length) {
      const ms = await models.ClanMembership.findAll({
        where: { clanId: { [Op.in]: clanIds }, role: 'mentee' },
        attributes: ['userId', 'joinedAt'],
      });
      ms.forEach((m) => add(m.userId, m.joinedAt));
    }
    const matches = await models.MentorMenteeMatch.findAll({
      where: { mentorId }, attributes: ['menteeId', 'createdAt'],
    });
    matches.forEach((m) => add(m.menteeId, m.createdAt));
    return map;
  }

  /** The mentee's most recent cohort-review attendance: { status, date } | null. */
  async _lastAttendance(menteeId, clanId = null) {
    if (!models.CohortReviewEntry || !models.CohortReviewSession) return null;
    const entry = await models.CohortReviewEntry.findOne({
      where: { menteeId, attendance: { [Op.ne]: null } },
      include: [{
        model: models.CohortReviewSession,
        as: 'session',
        attributes: ['sessionDate'],
        required: true,
        ...(clanId ? { where: { clanId } } : {}),
      }],
      order: [[{ model: models.CohortReviewSession, as: 'session' }, 'session_date', 'DESC']],
    });
    if (!entry) return null;
    return { status: entry.attendance, date: entry.session?.sessionDate || null };
  }

  /**
   * Full cohort-review attendance history for a mentee, newest first.
   * Only entries the mentee was actually marked on (present/absent/excused) —
   * a late-joiner has no entries for meetings before they joined, so this is
   * naturally "since they joined". Each: { sessionId, date, status, title }.
   */
  async getAttendanceHistory(menteeId, clanId = null) {
    if (!models.CohortReviewEntry || !models.CohortReviewSession) return [];
    const entries = await models.CohortReviewEntry.findAll({
      where: { menteeId, attendance: { [Op.ne]: null } },
      include: [{
        model: models.CohortReviewSession,
        as: 'session',
        attributes: ['id', 'sessionDate', 'title'],
        required: true,
        ...(clanId ? { where: { clanId } } : {}),
      }],
      order: [[{ model: models.CohortReviewSession, as: 'session' }, 'session_date', 'DESC']],
    });
    return entries.map((e) => ({
      sessionId: e.session?.id || e.sessionId,
      date: e.session?.sessionDate || null,
      status: e.attendance,
      title: e.session?.title || null,
    }));
  }

  /** Pick the most relevant enrollment for a mentee's cockpit card. */
  pickPrimaryEnrollment(enrollments) {
    if (!enrollments || !enrollments.length) return null;
    const active = enrollments.find((e) => ACTIVE_ENROLLMENT_STATUSES.includes(e.status));
    if (active) return active;
    // else most recently enrolled
    return [...enrollments].sort(
      (a, b) => new Date(b.enrolledAt || 0) - new Date(a.enrolledAt || 0)
    )[0];
  }

  computeOnTimeRate(tasks) {
    const completed = tasks.filter((t) => t.status === 'completed');
    if (!completed.length) return 100; // nothing late yet - don't penalise
    const onTime = completed.filter((t) => !t.isLate).length;
    return Math.round((onTime / completed.length) * 100);
  }

  /**
   * Credited progress: raw progress, plus time a mentor actually agreed to.
   *
   * Only accepted external delays count, and only for the days that were
   * granted. Two things used to be added here and are deliberately gone:
   *
   *   - A credit inferred from the free text occupation field by regular
   *     expression. It read "freelance" and "between jobs" and anything not in
   *     English as employment, gave nearly everybody the same nine points, and
   *     was ultimately a guess about somebody's life dressed up as a
   *     measurement. If availability should count, it has to be declared and
   *     confirmed, not inferred.
   *   - A credit for having open blockers. Raising a blocker is healthy, but it
   *     is not progress, and it is already read as a risk signal. Counting it
   *     twice, once as a worry and once as credit, meant the two numbers moved
   *     in opposite directions for the same fact.
   *
   * With those gone the credit is evidence only, which is why the ceiling is
   * lower: it no longer needs headroom for guesses. Most people now read at or
   * near their raw progress, and the gap means something when it appears.
   */
  computeRelativeProgress(absolute, { delays = [] } = {}) {
    const grantedDays = delays
      .filter((d) => d.accepted && d.category === 'external')
      .reduce((sum, d) => sum + (d.days || 0), 0);

    // A granted day is worth roughly a day and a half of the plan, because a
    // delay costs momentum as well as time.
    const credit = Math.min(20, grantedDays * 1.5);

    return clamp(Math.round(absolute + credit), Math.round(absolute), 100);
  }

  computeMomentum(tasks, lastActiveDays, hasWork = true) {
    // No assigned work yet → nothing to have momentum on (don't read as "dropping").
    if (!hasWork) return 'flat';
    const now = Date.now();
    const inWindow = (t, from, to) => {
      if (t.status !== 'completed' || !t.completedAt) return false;
      const c = new Date(t.completedAt).getTime();
      return c >= from && c < to;
    };
    const last7 = tasks.filter((t) => inWindow(t, now - 7 * 86400000, now)).length;
    const prev7 = tasks.filter((t) => inWindow(t, now - 14 * 86400000, now - 7 * 86400000)).length;

    if (lastActiveDays > 7) return 'down';
    if (last7 > prev7) return 'up';
    if (last7 < prev7) return 'down';
    return 'flat';
  }

  computeRisk({ absolute, relative, expected, lastActiveDays, openBlockers, highSeverityBlockers, momentum, hasWork = true }) {
    // A mentee with no assigned work isn't "at risk" - they're waiting on the
    // mentor to give them something. Don't escalate them (this is what made every
    // brand-new mentee read as high-risk via lastActiveDays = Infinity).
    if (!hasWork) return { risk: 'low', riskReason: null };

    const behind = expected != null ? Math.max(0, expected - absolute) : 0;
    const gap = relative - absolute; // how much logged friction explains

    // Silence is a question, not a verdict.
    //
    // This used to read `lastActiveDays > 10` as high risk, as the FIRST branch,
    // so it settled the answer before progress was looked at. On a real cohort
    // most people are quiet for more than ten days at some point, which put two
    // thirds of the organisation at risk and left every clan red. A signal that
    // fires for the majority carries nothing.
    //
    // Being quiet now only escalates alongside actually being behind. Someone at
    // 93% who has not opened the app for a fortnight has finished their work and
    // taken a breather; they are not the same as someone who stopped at 20%.
    const QUIET_DAYS = 14;
    const GONE_DAYS = 28;
    const NEARLY_DONE = 90;

    const quiet = lastActiveDays > QUIET_DAYS;
    const gone = lastActiveDays > GONE_DAYS;
    const unexplained = gap < 10; // logged friction does not account for it

    let level = 'low';
    const reasons = [];

    if (behind >= 25 && unexplained && (quiet || highSeverityBlockers >= 1)) {
      level = 'high';
      reasons.push('well behind the plan');
      if (highSeverityBlockers >= 1) reasons.push('a high-severity blocker is holding them back');
      else reasons.push(`quiet for ${lastActiveDays} days`);
    } else if (gone && absolute < NEARLY_DONE) {
      // A month of silence with work outstanding is worth chasing whatever the
      // percentage says.
      level = 'high';
      reasons.push(
        Number.isFinite(lastActiveDays)
          ? `no activity in ${lastActiveDays} days`
          : 'assigned work but never started'
      );
    } else if (behind >= 15 || openBlockers > 0 || momentum === 'down' || quiet) {
      level = 'watch';
      if (behind >= 15 && unexplained) reasons.push('slipping behind the plan');
      if (openBlockers > 0) reasons.push(`${openBlockers} open blocker${openBlockers > 1 ? 's' : ''}`);
      if (momentum === 'down') reasons.push('momentum is dropping');
      if (quiet) reasons.push(`quiet for ${lastActiveDays} days`);
    }

    // If they're behind but friction explains it, soften the message.
    if (level !== 'low' && gap >= 10 && behind >= 15) {
      reasons.push('but logged real constraints - fighting to keep up');
    }

    return { risk: level, riskReason: reasons.length ? capitalize(reasons.join(', ')) : null };
  }

  async buildMenteeRow(menteeId, preloads = null) {
    if (preloads?.historical?.[menteeId]) return preloads.historical[menteeId];
    let mentee, tasks, delays, blockers, lastAttendance;

    if (preloads) {
      mentee = preloads.users[menteeId];
      if (!mentee) return null;

      const allTasks = preloads.tasks[menteeId] || [];
      const enrollment = this.pickPrimaryEnrollment(mentee.enrollments);
      // Preloads for cohort/program scope already exclude standing via taskFilterForScope.
      // Standing-only scope returns standing tasks for activity views — not program scores.
      // Unscoped + enrollment: keep only that enrollment's tasks (standing has null enrollment).
      tasks = preloads.scoped || !enrollment ? allTasks : allTasks.filter((t) => t.enrollmentId === enrollment.id);

      delays = preloads.delays[menteeId] || [];
      blockers = preloads.blockers[menteeId] || [];
      lastAttendance = preloads.attendance[menteeId] || null;
    } else {
      mentee = await models.User.findByPk(menteeId, {
        attributes: ['id', 'firstName', 'lastName', 'email', 'phone', 'profilePictureUrl'],
        include: [
          { model: models.MenteeProfile, as: 'menteeProfile', attributes: ['lastActivityDate', 'currentOccupation'] },
          {
            model: models.Enrollment,
            as: 'enrollments',
            required: false,
            include: [
              { model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'totalDurationWeeks'] }
            ]
          }
        ]
      });
      if (!mentee) return null;

      const enrollment = this.pickPrimaryEnrollment(mentee.enrollments);
      const taskWhere = { menteeId };
      if (enrollment) taskWhere.enrollmentId = enrollment.id;
      tasks = await models.AssignedTask.findAll({
        where: taskWhere,
        attributes: ['id', 'status', 'isLate', 'completedAt', 'dueDate', 'enrollmentId', 'pointsAwarded'],
        include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['difficulty', 'type'], required: false }]
      });

      delays = await models.DelayEvent.findAll({
        where: { menteeId },
        attributes: ['days', 'accepted', 'category']
      });

      blockers = await models.Blocker.findAll({
        where: { menteeId, status: 'open' },
        attributes: ['id', 'severity']
      });
    }

    const enrollment = this.pickPrimaryEnrollment(mentee.enrollments);

    const liveTasks = tasks.filter(t => t.status !== 'cancelled');
    const weight = t => require('../config/scoring').difficultyWeight(t.roadmapTask?.difficulty);
    const totalWeight = liveTasks.reduce((sum, t) => sum + weight(t), 0);
    const absolute = preloads?.scoped ? (totalWeight ? Math.round(liveTasks.filter(t => t.status === 'completed').reduce((sum, t) => sum + weight(t), 0) / totalWeight * 100) : 0)
      : enrollment ? Math.round(Number(enrollment.overallProgressPercentage) || 0) : 0;
    const onTimeRate = this.computeOnTimeRate(tasks);
    const pendingApprovals = tasks.filter((t) => t.status === 'submitted').length;
    const openBlockers = blockers.length;
    const highSeverityBlockers = blockers.filter((b) => b.severity === 'high').length;
    const lastActivityDate = preloads?.scoped
      ? [...tasks.flatMap(t => [t.completedAt, t.submittedAt, t.startedAt]), lastAttendance?.date].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null
      : mentee.menteeProfile?.lastActivityDate || null;
    const parsedReferenceTime = preloads?.asOfEnd
      ? new Date(preloads.asOfEnd).getTime()
      : Date.now();
    const referenceTime = Number.isFinite(parsedReferenceTime)
      ? parsedReferenceTime
      : Date.now();
    const lastActiveDays = daysSince(lastActivityDate, referenceTime);

    const week = enrollment?.currentWeek || 0;
    const totalWeeks = enrollment?.program?.totalDurationWeeks || 0;
    const expected = totalWeeks ? clamp(Math.round((week / totalWeeks) * 100), 0, 100) : null;

    const relativeProgress = this.computeRelativeProgress(absolute, { delays });
    const hasWork = tasks.length > 0;
    const momentum = this.computeMomentum(tasks, lastActiveDays, hasWork);
    const { risk, riskReason } = this.computeRisk({
      absolute, relative: relativeProgress, expected, lastActiveDays,
      openBlockers, highSeverityBlockers, momentum, hasWork
    });

    // Concrete, rule-based "why" chips for the at-risk / review cards (no AI).
    const signals = this._buildSignals({ tasks, lastActiveDays, onTimeRate, openBlockers, highSeverityBlockers, momentum, pendingApprovals, referenceTime });

    // Their most recent cohort-review attendance (for the "last meeting" chip).
    if (!preloads) {
      lastAttendance = await this._lastAttendance(menteeId);
    }

    return {
      id: mentee.id,
      name: `${mentee.firstName} ${mentee.lastName}`.trim(),
      avatar: initialsOf(mentee.firstName, mentee.lastName),
      email: mentee.email,
      phone: mentee.phone || null,
      profilePictureUrl: mentee.profilePictureUrl || null,
      program: enrollment?.program?.name || '-',
      // The id as well as the name: a name cannot be filtered on reliably
      // once two programmes share one, and admin lists filter by programme.
      programId: enrollment?.program?.id || enrollment?.programId || null,
      level: '-',
      week,
      totalWeeks,
      absoluteProgress: absolute,
      relativeProgress,
      onTimeRate,
      pendingApprovals,
      openBlockers,
      momentum,
      risk,
      riskReason,
      signals,
      avgRating: preloads?.scoped ? (() => { const rated = tasks.filter(t => t.finalRating != null); return rated.length ? rated.reduce((s, t) => s + Number(t.finalRating), 0) / rated.length : 0; })() : enrollment ? Number(enrollment.avgTaskRating) || 0 : 0,
      extensions: delays.filter(d => d.accepted).length,
      lastActive: lastActivityDate ? humanizeDays(lastActiveDays) : 'never',
      lastAttendance, // { status, date } | null — most recent review attendance
      taskCount: tasks.length, // total assigned tasks — 0 = never been given work
      tasksCompleted: tasks.filter((t) => t.status === 'completed').length, // real output, for effort-weighted leaderboard
      completedTasks: tasks.filter((t) => t.status === 'completed'),
      pointsEarned: tasks.filter((t) => t.status === 'completed').reduce((s, t) => s + (t.pointsAwarded || 0), 0),
      // Per-difficulty counts on completed tasks — drives the leaderboard breakdown and AI report brief.
      tasksEasy:   tasks.filter((t) => t.status === 'completed' && (t.roadmapTask?.difficulty || '').toLowerCase() === 'easy').length,
      tasksMedium: tasks.filter((t) => t.status === 'completed' && (t.roadmapTask?.difficulty || '').toLowerCase() === 'medium').length,
      tasksHard:   tasks.filter((t) => t.status === 'completed' && ['hard', 'expert'].includes((t.roadmapTask?.difficulty || '').toLowerCase())).length,
      sentiment: 'neutral'
    };
  }

  /** Concrete signal chips ("No activity in 6 days", "2 tasks untouched past due"…). */
  _buildSignals({ tasks, lastActiveDays, onTimeRate, openBlockers, highSeverityBlockers, momentum, pendingApprovals, referenceTime = Date.now() }) {
    const now = referenceTime;
    const untouched = tasks.filter((t) => ['assigned', 'not_started'].includes(t.status) && t.dueDate && new Date(t.dueDate).getTime() < now).length;
    const lateCount = tasks.filter((t) => t.isLate).length;
    const out = [];
    if (Number.isFinite(lastActiveDays) && lastActiveDays >= 3) out.push(`No activity in ${lastActiveDays} days`);
    if (untouched > 0) out.push(`${untouched} task${untouched > 1 ? 's' : ''} untouched past due date`);
    if (highSeverityBlockers > 0) out.push(`${highSeverityBlockers} high-severity blocker${highSeverityBlockers > 1 ? 's' : ''}`);
    else if (openBlockers > 0) out.push(`${openBlockers} open blocker${openBlockers > 1 ? 's' : ''}`);
    if (lateCount > 0 && onTimeRate < 100) out.push(`Submits late but consistently (${onTimeRate}% on-time)`);
    if (momentum === 'down') out.push('Momentum dropping');
    if (pendingApprovals > 0) out.push(`${pendingApprovals} submission${pendingApprovals > 1 ? 's' : ''} awaiting your review`);
    return out.slice(0, 4);
  }

  /**
   * Rich single-mentee profile for the mentor's mentee page: the computed row
   * plus full blockers/delays, tasks grouped by status, and a derived
   * (rule-based, real) summary + signals. The summary is an honest read of the
   * mentee's actual stats - not a fabricated narrative - until the LLM-backed
   * summary feature is wired in.
   */
  async getMenteeDetail(menteeId, { clanId = null } = {}) {
    const scope = await this.workScopeForClan(clanId);
    // Critical path: the mentee record itself. If this fails (or doesn't exist)
    // the profile can't render — fail loudly so the controller returns a 404.
    const [mentee, optional] = await Promise.all([
      models.User.findByPk(menteeId, {
        attributes: ['id', 'firstName', 'lastName', 'email', 'phone', 'profilePictureUrl'],
        include: [
          // The streak comes with the profile because showing up is the one
          // progress signal a standing clan HAS — it has no enrollment, so no
          // week number, no programme length and no overall percentage.
          { model: models.MenteeProfile, as: 'menteeProfile', attributes: ['lastActivityDate', 'currentOccupation', 'personality', 'currentStreakDays', 'longestStreakDays'] },
          {
            model: models.Enrollment,
            as: 'enrollments',
            required: false,
            ...(scope.programId ? { where: { programId: scope.programId } } : {}),
            include: [{ model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'totalDurationWeeks', 'closedAt'] }]
          }
        ]
      }),
      // Enrichment sections are optional — a hiccup in one must not 500 the whole
      // profile, so they run under Promise.allSettled and each falls back below.
      // Reads are delegated to the owning domain services (SRP/DIP): cohortService
      // assembles the profile, it doesn't know other domains' schemas.
      Promise.allSettled([
        taskService.listMenteeProfileTasks(menteeId, clanId),
        frictionService.listDelaysFor(menteeId, clanId),
        frictionService.listBlockersWithTask(menteeId, clanId),
        insightService.getInsightsByMentee(menteeId),
        models.MeetingNote.findAll({
          where: { menteeId },
          order: [['date', 'DESC']],
          include: [{ model: models.User, as: 'author', attributes: ['firstName', 'lastName'] }]
        }),
        models.Collaborator.findAll({ where: { menteeId }, order: [['created_at', 'DESC']] }),
        dailyLogService.list(menteeId, 7, clanId),
        this._lastAttendance(menteeId, clanId)
      ])
    ]);

    if (!mentee) return null;

    // Standing clans have no program enrollment. Clear inherited enrollments so
    // week / program metrics from a completed cohort do not appear here.
    if (scope.standing && Array.isArray(mentee.enrollments)) {
      mentee.enrollments = [];
    }

    // Order must mirror the Promise.allSettled array above — one entry per section.
    const SECTIONS = ['tasks', 'delays', 'blockers', 'insights', 'notes', 'collaborators', 'dailyLogs', 'attendance'];

    // Per-section fallback: fulfilled → value, rejected → sane default (the
    // failure is ALSO recorded in sectionErrors + logged, never silently hidden).
    const settled = (i, fallback) => (optional[i].status === 'fulfilled' ? optional[i].value : fallback);
    const sectionErrors = {};
    optional.forEach((r, i) => {
      if (r.status === 'rejected') {
        const section = SECTIONS[i];
        sectionErrors[section] = r.reason?.message || 'Failed to load';
        logger.warn(`getMenteeDetail: ${section} failed to load`, { menteeId, error: r.reason?.message });
      }
    });
    const allTasks = settled(0, []);
    const allDelays = settled(1, []);
    const allBlockers = settled(2, []);
    const insights = settled(3, []);
    const meetingNotes = settled(4, []);
    const collaborators = settled(5, []);
    const dailyLogs = settled(6, []);
    const lastAttendance = settled(7, null);

    // Day-by-day progress per in-flight task, for the review screen's one liner.
    // Deliberately outside the Promise.allSettled block above: it is additive,
    // and a profile that loses this section is still a perfectly good profile.
    let taskProgress = [];
    try {
      taskProgress = await require('./taskProgressService').summaryForMentee(menteeId, { clanId });
    } catch (error) {
      logger.warn('getMenteeDetail: taskProgress failed to load', { menteeId, error: error.message });
    }

    const openBlockers = allBlockers.filter((b) => b.status === 'open');
    const preloads = {
      users: { [menteeId]: mentee },
      tasks: { [menteeId]: allTasks },
      delays: { [menteeId]: allDelays },
      blockers: { [menteeId]: openBlockers },
      attendance: { [menteeId]: lastAttendance },
      scoped: Boolean(clanId),
      historical: {}
    };

    const row = await this.buildMenteeRow(menteeId, preloads);
    if (!row) return null;

    const completed = allTasks.filter((t) => t.status === 'completed').length;

    const tasksByStatus = {};
    allTasks.forEach((t) => {
      const key = t.status || 'assigned';
      (tasksByStatus[key] = tasksByStatus[key] || []).push({
        id: t.id,
        title: t.titleOverride || t.roadmapTask?.title || 'Task',
        type: t.typeOverride || t.roadmapTask?.type || null,
        // A personal plan item records the mentee as who set it. Nobody assigned it.
        source: t.mentorId === menteeId ? 'Added by the mentee' : null,
        status: t.status,
        dueDate: t.dueDate,
        submittedAt: t.submittedAt || null,
        completedAt: t.completedAt || null,
        isLate: t.isLate,
        finalRating: t.finalRating != null ? Number(t.finalRating) : null
      });
    });

    const aiSummary = buildSummary(row);
    const aiSignals = buildSignals(row, { completed }, allDelays);

    return {
      ...row,
      currentOccupation: mentee.menteeProfile?.currentOccupation || null,
      aiSummary,
      aiSignals,
      blockers: allBlockers.map((b) => ({
        id: b.id,
        title: b.title,
        category: b.category,
        severity: b.severity,
        status: b.status,
        daysOpen: Math.max(0, daysSince(b.openedAt)),
        taskTitle: b.task?.roadmapTask?.title || null
      })),
      delays: allDelays.map((d) => ({
        id: d.id,
        reason: d.reason,
        kind: d.kind,
        days: d.days,
        accepted: d.accepted,
        category: d.category,
        aiRationale: d.aiRationale,
        occurredAt: d.occurredAt
      })),
      personality: mentee.menteeProfile?.personality || null,
      insights: insights.map((i) => ({
        id: i.id,
        kind: i.kind,
        note: i.note,
        source: i.source,
        at: i.createdAt,
        by: i.author ? `${i.author.firstName} ${i.author.lastName}`.trim() : null
      })),
      notes: meetingNotes.map((n) => ({
        id: n.id,
        date: n.date,
        kind: n.kind,
        summary: n.summary,
        sentiment: n.sentiment,
        issues: n.issues || [],
        nextSteps: n.nextSteps || [],
        by: n.attributedTo || (n.author ? `${n.author.firstName} ${n.author.lastName}`.trim() : null)
      })),
      collaborators: collaborators.map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        email: c.email,
        status: c.status
      })),
      // Per-task progress, one line each, for the cohort review screen. Attached
      // to the profile the review page already loads rather than a second
      // request, so walking 20 mentees does not become 20 extra round trips.
      taskProgress,
      /**
       * Showing up, counted from the daily log itself.
       *
       * The mentee's own progress page had nothing true to say to somebody in
       * a standing clan: week, programme length and overall percentage all
       * come off an enrollment, and a standing clan has none, so a mentee
       * three days into a streak with five tasks in flight was shown four
       * zeroes and "Not started". The log is the thing that actually measures
       * them, and it was the one thing the page never read.
       *
       * `loggedLast7` counts DAYS, not rows: one row per mentee per day is
       * the table's unique key, but the window is what makes the number mean
       * "five of the last seven".
       */
      consistency: (() => {
        const today = new Date();
        const keyOf = (offset) => {
          const d = new Date(today);
          d.setUTCDate(d.getUTCDate() - offset);
          return d.toISOString().split('T')[0];
        };
        const last7 = new Set(Array.from({ length: 7 }, (_, i) => keyOf(i)));
        const keys = new Set(dailyLogs.map((l) => l.dateKey));
        return {
          currentStreakDays: Number(mentee.menteeProfile?.currentStreakDays || 0),
          longestStreakDays: Number(mentee.menteeProfile?.longestStreakDays || 0),
          loggedLast7: [...keys].filter((k) => last7.has(k)).length,
          lastLoggedOn: dailyLogs.length ? dailyLogs[0].dateKey : null,
          // In flight right now, which is what a standing-clan mentee is doing
          // even when nothing is finished and the percentage reads zero.
          inFlight: allTasks.filter((t) => ['assigned', 'in_progress', 'revision_needed'].includes(t.status)).length,
          taskCount: allTasks.length,
          completedCount: completed,
        };
      })(),
      dailyLogs: dailyLogs.map((l) => ({
        dateKey: l.dateKey,
        tasksDone: (l.tasksDone || []).length,
        note: l.note,
        loggedAt: l.loggedAt
      })),
      tasksByStatus,
      sectionErrors: Object.keys(sectionErrors).length ? sectionErrors : undefined
    };
  }

  /**
   * Send a gentle nudge to a mentee (in-app notification). Used from the
   * At-Risk view for someone going quiet.
   */
  async sendNudge(mentorId, menteeId, message, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, mentorId);
    const mentee = await models.User.findByPk(menteeId, { attributes: ['id', 'firstName'] });
    if (!mentee) throw new NotFoundError('Mentee not found');

    const body = (message && message.trim())
      || `Just checking in, ${mentee.firstName} - how's it going? Let me know if anything's blocking you.`;

    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.MENTOR_NUDGE,
      recipients: [{ userId: menteeId }],
      payload: {
        title: 'A nudge from your mentor',
        message: body,
        actionUrl: '/mentee/tasks',
        actionLabel: 'Open my tasks',
        relatedEntityType: 'user',
        relatedEntityId: mentorId
      }
    });

    return { sent: true };
  }

  /** Set a mentee's working-style read (0-100 dims). */
  async updatePersonality(menteeId, dims = {}, actorId = null, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, actorId);
    const profile = await models.MenteeProfile.findOne({ where: { userId: menteeId } });
    if (!profile) throw new NotFoundError('Mentee profile not found');
    const clampDim = (v) => (v == null ? null : clamp(Math.round(Number(v) || 0), 0, 100));
    const next = {
      consistency: clampDim(dims.consistency),
      communication: clampDim(dims.communication),
      resilience: clampDim(dims.resilience),
      independence: clampDim(dims.independence)
    };
    // Merge so a manual edit doesn't wipe the personality "read" text (or vice
    // versa); dims live at the top level (what the profile's Working-style card reads).
    const current = (profile.personality && typeof profile.personality === 'object') ? profile.personality : {};
    profile.personality = { ...current, ...next, updatedAt: new Date().toISOString() };
    await profile.save();
    return profile.personality;
  }

  /** Invite a specialist collaborator to a mentee. */
  async addCollaborator(menteeId, { name, role, email }, invitedBy, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, invitedBy);
    if (!name || !name.trim() || !role || !role.trim()) throw new ValidationError('name and role are required');
    return models.Collaborator.create({
      menteeId,
      name: name.trim(),
      role: role.trim(),
      email: email || null,
      status: 'invited',
      invitedBy: invitedBy || null
    });
  }

  async removeCollaborator(menteeId, collaboratorId, actorId = null, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, actorId);
    const collab = await models.Collaborator.findOne({ where: { id: collaboratorId, menteeId } });
    if (!collab) throw new NotFoundError('Collaborator not found');
    await collab.destroy();
    return { removed: true };
  }

  /** Log a 1:1 (or standup/review/pairing) note about a mentee. */
  async logMeetingNote(menteeId, data, mentorId, clanId = null) {
    const resolvedClanId = await this._assertMenteeClanWritable(menteeId, clanId, mentorId);
    if (!data.summary || !data.summary.trim()) throw new ValidationError('summary is required');

    const workingStyle = this._sanitizeWorkingStyle(data.workingStyle);
    const personalityRead = (data.personalityRead || '').trim() || null;
    const blockerTitles = (Array.isArray(data.blockers) ? data.blockers : [])
      .map((b) => String(b || '').trim()).filter(Boolean);

    // "Logged by" attribution: default to the authenticated mentor's own name.
    let attributedTo = (data.attributedTo || '').trim() || null;
    const attributedToId = data.attributedToId || null;
    if (!attributedTo) {
      const me = await models.User.findByPk(mentorId, { attributes: ['firstName', 'lastName'] });
      attributedTo = me ? `${me.firstName || ''} ${me.lastName || ''}`.trim() || null : null;
    }

    const note = await models.MeetingNote.create({
      menteeId,
      mentorId,
      scheduledMeetingId: data.scheduledMeetingId || null,
      date: data.date || new Date(),
      kind: data.kind || '1:1',
      summary: data.summary.trim(),
      sentiment: data.sentiment || 'neutral',
      issues: Array.isArray(data.issues) ? data.issues : [],
      nextSteps: Array.isArray(data.nextSteps) ? data.nextSteps : [],
      personalityRead,
      workingStyle,
      blockers: blockerTitles,
      attributedTo,
      attributedToId,
      createdBy: mentorId
    });

    try {
      const gamificationService = require('./gamificationService');
      await gamificationService.checkAndAwardBadges(mentorId);
    } catch (err) {
      console.error('[Gamification] mentor badge check after meeting log failed:', err.message);
    }

    // Make "blockers to track" REAL: open Blocker records so they surface on
    // At-risk and feed the relative-grading blocker credit.
    if (blockerTitles.length) {
      await models.Blocker.bulkCreate(blockerTitles.map((title) => ({
        menteeId,
        clanId: resolvedClanId,
        title: title.slice(0, 255),
        category: 'technical',
        severity: 'medium',
        status: 'open',
        createdBy: mentorId
      })));
    }

    // Flow the latest personality + working-style read onto the mentee's profile
    // so it shows there and feeds the AI summary (latest read wins, merged).
    if (personalityRead || workingStyle) {
      const profile = await models.MenteeProfile.findOne({ where: { userId: menteeId } });
      if (profile) {
        const current = (profile.personality && typeof profile.personality === 'object') ? profile.personality : {};
        await profile.update({
          personality: {
            ...current,
            ...(workingStyle || {}), // dims at the top level → render in the Working-style card
            ...(personalityRead ? { read: personalityRead } : {}),
            updatedAt: new Date().toISOString()
          }
        });
      }
    }

    return note;
  }

  /** Clamp working-style calibration to known 0-100 axes; null if nothing usable. */
  _sanitizeWorkingStyle(ws) {
    if (!ws || typeof ws !== 'object') return null;
    const axes = ['consistency', 'communication', 'resilience', 'independence'];
    const out = {};
    for (const a of axes) {
      const n = Number(ws[a]);
      if (Number.isFinite(n)) out[a] = clamp(Math.round(n), 0, 100);
    }
    return Object.keys(out).length ? out : null;
  }

  /**
   * Record cohort-review attendance for a mentee TODAY, idempotently: one 'review'
   * note per mentor+mentee per day carries the attendance, so re-marking just
   * updates it (and it shows on the mentee's timeline). Returns { menteeId, attendance }.
   */
  async setAttendance(menteeId, mentorId, status, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, mentorId);
    if (!['present', 'absent', 'excused'].includes(status)) throw new ValidationError('invalid attendance status');
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const existing = await models.MeetingNote.findOne({
      where: { mentorId, menteeId, kind: 'review', date: { [Op.gte]: start } },
      order: [['date', 'DESC']]
    });
    if (existing) {
      existing.attendance = status;
      await existing.save();
    } else {
      await models.MeetingNote.create({
        menteeId, mentorId, kind: 'review',
        summary: `Cohort review - marked ${status}`,
        sentiment: 'neutral', attendance: status, createdBy: mentorId
      });
    }
    return { menteeId, attendance: status };
  }

  /** Today's attendance map { menteeId: status } for this mentor's review session. */
  async getTodayAttendance(mentorId) {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const rows = await models.MeetingNote.findAll({
      where: { mentorId, kind: 'review', date: { [Op.gte]: start }, attendance: { [Op.ne]: null } },
      attributes: ['menteeId', 'attendance']
    });
    const map = {};
    rows.forEach((r) => { map[r.menteeId] = r.attendance; });
    return map;
  }

  /** Log a mentor insight/observation about a mentee. */
  async addInsight(menteeId, { kind, note, source }, createdBy, clanId = null) {
    await this._assertMenteeClanWritable(menteeId, clanId, createdBy);
    if (!note || !note.trim()) throw new ValidationError('note is required');
    return models.Insight.create({
      menteeId,
      kind: kind || 'general',
      note: note.trim(),
      source: source || null,
      createdBy: createdBy || null
    });
  }

  /**
   * Bulk-load everything buildMenteeRow needs for a set of mentees in a handful
   * of queries, so a caller can build MANY rows without the per-mentee N+1. Pass
   * the returned object straight into buildMenteeRow(id, preloads). Shared by
   * getCohort AND the admin clan-health / insights views.
   */
  /**
   * Resolve work scope for mentor reporting. Standing clans use their own tasks;
   * cohort clans (and the merged "all" view) keep standing work out of program results.
   */
  async workScopeForClan(clanId) {
    if (!clanId) return {};
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'programId', 'kind'] });
    if (!clan) return { clanId };
    // `standing` here means "scope this by clanId alone" — true for every
    // clan outside the programme's accounting, a selection round included.
    if (isNonProgrammeClan(clan)) return { clanId, standing: true };
    return { clanId, programId: clan.programId || null };
  }

  /**
   * SQL fragment for assigned_tasks so cohort/program scores never mix standing work.
   * Standing scopes: only that clan's rows. Cohort/program: legacy NULL + cohort
   * clans only (standing excluded).
   */
  taskSql({ programId = null, clanId = null, standing = false } = {}, alias = '') {
    const p = alias ? `${alias}.` : '';
    const org = sequelize.escape(requireWorkspaceId());
    // System Pool qualifying work has clan_id NULL like legacy rows, so without
    // this it would fall into the legacy branch below and count towards scores.
    const notPoolWork = `${p}pool_member_id IS NULL AND `;
    if (standing && clanId) {
      return `${notPoolWork}${p}clan_id = ${sequelize.escape(clanId)}`;
    }
    return `${notPoolWork}${clanId ? `${p}clan_id = ${sequelize.escape(clanId)} AND ` : ''}
    (${p}clan_id IS NULL OR ${p}clan_id IN (SELECT id FROM clans WHERE organization_id = ${org} AND kind = 'cohort'))
    ${programId ? `AND ${p}enrollment_id IN (SELECT id FROM enrollments WHERE organization_id = ${org} AND program_id = ${sequelize.escape(programId)})` : ''}`;
  }

  taskWhere(scope = {}) {
    return { [Op.and]: literal(this.taskSql(scope, '"AssignedTask"')) };
  }

  clanWhere({ programId = null, clanId = null } = {}) {
    const org = sequelize.escape(requireWorkspaceId());
    if (clanId) return { clanId };
    return {
      clanId: {
        [Op.in]: literal(`(SELECT id FROM clans WHERE organization_id = ${org} AND kind = 'cohort'${
          programId ? ` AND program_id = ${sequelize.escape(programId)}` : ''
        })`),
      },
    };
  }

  taskFilterForScope(scope = {}) {
    if (scope.standing) return { clanId: scope.clanId };
    return this.taskWhere(scope);
  }

  clanFilterForScope(scope = {}) {
    if (scope.standing) return { clanId: scope.clanId };
    return this.clanWhere(scope);
  }

  async preloadMenteeData(menteeIds, scope = {}) {
    const ids = [...new Set(menteeIds)].filter(Boolean);
    if (!ids.length) return { users: {}, tasks: {}, delays: {}, blockers: {}, attendance: {}, historical: {}, scoped: false, asOfEnd: scope.asOfEnd || null };
    const inIds = { [Op.in]: ids };
    const taskFilter = this.taskFilterForScope(scope);
    const clanFilter = this.clanFilterForScope(scope);
    const asOfEndMs = scope.asOfEnd ? new Date(scope.asOfEnd).getTime() : null;

    const [allUsers, loadedTasks, allDelays, allBlockers] = await Promise.all([
      models.User.findAll({
        where: { id: inIds },
        attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl'],
        include: [
          { model: models.MenteeProfile, as: 'menteeProfile', attributes: ['lastActivityDate', 'currentOccupation'] },
          {
            model: models.Enrollment,
            as: 'enrollments',
            required: false,
            ...(scope.programId ? { where: { programId: scope.programId } } : {}),
            include: [{ model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'totalDurationWeeks', 'closedAt'] }]
          }
        ]
      }),
      models.AssignedTask.findAll({
        where: {
          menteeId: inIds,
          ...taskFilter,
          ...(asOfEndMs != null ? { assignedAt: { [Op.lte]: scope.asOfEnd } } : {}),
        },
        attributes: ['id', 'status', 'isLate', 'completedAt', 'submittedAt', 'startedAt', 'finalRating', 'dueDate', 'menteeId', 'enrollmentId', 'pointsAwarded', 'assignedAt'],
        include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['difficulty', 'type'], required: false }]
      }),
      models.DelayEvent.findAll({
        where: { menteeId: inIds, ...clanFilter },
        attributes: ['days', 'accepted', 'category', 'menteeId']
      }),
      models.Blocker.findAll({
        where: { menteeId: inIds, status: 'open', ...clanFilter },
        attributes: ['id', 'severity', 'menteeId']
      })
    ]);

    // When scoring as-of a close date, strip completions/submissions that happened after that day.
    const allTasks = asOfEndMs == null ? loadedTasks : loadedTasks.map((t) => {
      const completedMs = t.completedAt ? new Date(t.completedAt).getTime() : null;
      if (t.status === 'completed' && completedMs != null && completedMs > asOfEndMs) {
        const plain = t.get({ plain: true });
        return {
          ...plain,
          status: t.startedAt || t.submittedAt ? 'in_progress' : 'assigned',
          completedAt: null,
          finalRating: null,
          pointsAwarded: 0,
          isLate: false,
        };
      }
      const submittedMs = t.submittedAt ? new Date(t.submittedAt).getTime() : null;
      if (submittedMs != null && submittedMs > asOfEndMs && ['submitted', 'under_review', 'revision_needed'].includes(t.status)) {
        const plain = t.get({ plain: true });
        return {
          ...plain,
          status: t.startedAt ? 'in_progress' : 'assigned',
          submittedAt: null,
        };
      }
      return t;
    });

    // Most-recent attendance per mentee (same filter/order as _lastAttendance).
    const attendance = {};
    if (models.CohortReviewEntry && models.CohortReviewSession) {
      const sessionWhere = { ...clanFilter };
      if (scope.asOfDateKey) sessionWhere.sessionDate = { [Op.lte]: scope.asOfDateKey };
      const entries = await models.CohortReviewEntry.findAll({
        where: { menteeId: inIds, attendance: { [Op.ne]: null } },
        include: [{ model: models.CohortReviewSession, as: 'session', attributes: ['sessionDate'], required: true, where: sessionWhere }],
        order: [['menteeId', 'ASC'], [{ model: models.CohortReviewSession, as: 'session' }, 'session_date', 'DESC']]
      });
      for (const e of entries) {
        if (!attendance[e.menteeId]) {
          attendance[e.menteeId] = { status: e.attendance, date: e.session?.sessionDate || null };
        }
      }
    }

    const groupBy = (arr, key) => arr.reduce((acc, item) => {
      (acc[item[key]] = acc[item[key]] || []).push(item);
      return acc;
    }, {});

    const historical = {};
    // Standing has no program enrollment — drop cohort enrollments so week /
    // program progress from a completed clan never shapes standing scores.
    if (scope.standing) {
      for (const u of allUsers) {
        if (Array.isArray(u.enrollments)) u.enrollments = [];
      }
    }
    return {
      historical,
      scoped: Boolean(scope.programId || scope.clanId || scope.standing),
      asOfEnd: scope.asOfEnd || null,
      users: allUsers.reduce((acc, u) => { acc[u.id] = u; return acc; }, {}),
      tasks: groupBy(allTasks, 'menteeId'),
      delays: groupBy(allDelays, 'menteeId'),
      blockers: groupBy(allBlockers, 'menteeId'),
      attendance
    };
  }

  /**
   * The mentor's roster: the people who are active in these clans.
   *
   * Paused mentees are deliberately not here. Pausing takes somebody out of
   * reports, reminders and reviews — that is the whole point of it — and the
   * place to bring one back is the paused list on My Mentees, which exists
   * for exactly that. A review screen that still listed them would be asking
   * the mentor to step past the same greyed-out row every week.
   */
  async getCohort(mentorId, { clanId = null } = {}) {
    const menteeIds = await this.resolveMenteeIds(mentorId, clanId ? { clanIds: [clanId] } : {});
    if (!menteeIds.length) return { cohort: [], totals: { mentees: 0, pendingApprovals: 0, openBlockers: 0, atRisk: 0, onTimeRate: 0 } };

    const scope = await this.workScopeForClan(clanId);
    const [preloads, clanMapRes] = await Promise.all([
      this.preloadMenteeData(menteeIds, scope),
      (async () => {
        const { clanIds, clanNameById } = await this.mentorClanMap(mentorId);
        const scopedClanIds = clanId ? clanIds.filter((id) => id === clanId) : clanIds;
        let menteeMemberships = [];
        if (scopedClanIds.length) {
          menteeMemberships = await models.ClanMembership.findAll({
            where: {
              clanId: { [Op.in]: scopedClanIds },
              role: 'mentee',
              status: 'active',
            },
            attributes: ['userId', 'clanId'],
          });
        }
        return { clanIds: scopedClanIds, clanNameById, menteeMemberships };
      })()
    ]);

    const rows = await Promise.all(menteeIds.map((id) => this.buildMenteeRow(id, preloads)));
    const cohort = rows.filter(Boolean);

    const { clanIds, clanNameById, menteeMemberships } = clanMapRes;
    if (clanIds.length) {
      // All memberships for sidebar scope — first-wins hid standing dual-members.
      const clansByMentee = new Map();
      for (const m of menteeMemberships) {
        const list = clansByMentee.get(m.userId) || [];
        list.push({ id: m.clanId, name: clanNameById.get(m.clanId) || null });
        clansByMentee.set(m.userId, list);
      }
      cohort.forEach((r) => {
        const clans = clansByMentee.get(r.id) || [];
        r.clans = clans;
        r.clan = clanId
          ? (clans.find((c) => c.id === clanId) || clans[0] || null)
          : (clans[0] || null);
      });
    } else {
      cohort.forEach((r) => { r.clan = null; r.clans = []; });
    }

    // New-mentee flag: joined the platform within the last NEW_MENTEE_DAYS, so a
    // mentor can spot a brand-new mentee at a glance (they need more hand-holding,
    // and "no activity yet" is expected, not a risk signal).
    const NEW_MENTEE_DAYS = 10;
    const newCutoff = Date.now() - NEW_MENTEE_DAYS * 86400000;
    const createdRows = await models.User.findAll({
      where: { id: { [Op.in]: menteeIds } }, attributes: ['id', 'createdAt'], raw: true,
    });
    const createdById = new Map(createdRows.map((u) => [u.id, u.createdAt]));
    cohort.forEach((r) => {
      const joined = createdById.get(r.id);
      r.joinedAt = joined || null;
      r.isNew = !!joined && new Date(joined).getTime() >= newCutoff;
      r.daysSinceJoined = joined ? Math.floor((Date.now() - new Date(joined).getTime()) / 86400000) : null;
    });

    // Everyone on this roster is taking part — a paused mentee never reaches
    // it — so the totals are simply the roster.
    const totals = {
      mentees: cohort.length,
      pendingApprovals: cohort.reduce((n, m) => n + m.pendingApprovals, 0),
      openBlockers: cohort.reduce((n, m) => n + m.openBlockers, 0),
      atRisk: cohort.filter((m) => m.risk !== 'low').length,
      onTimeRate: cohort.length
        ? Math.round(cohort.reduce((n, m) => n + m.onTimeRate, 0) / cohort.length)
        : 0,
    };

    return { cohort, totals };
  }

  /**
   * Period-scoped THROUGHPUT for the mentor's whole cohort over the last 7
   * (week) or 30 (month) days. Unlike the cohort snapshot (which is "now"),
   * these numbers describe what actually happened inside the window - so the
   * Reports week/month toggle changes them for real.
   */
  async getPeriodActivity(mentorId, period = 'week', { clanId = null } = {}) {
    const days = period === 'month' ? 30 : 7;
    const since = new Date(Date.now() - days * 86400000);
    const menteeIds = await this.resolveMenteeIds(mentorId, clanId ? { clanIds: [clanId] } : {});
    if (!menteeIds.length) {
      return { period, days, totalMentees: 0, tasksCompleted: 0, onTime: 0, onTimeRate: 0, pointsEarned: 0, blockersOpened: 0, blockersResolved: 0, activeMentees: 0 };
    }
    const inCohort = { [Op.in]: menteeIds };
    const scope = await this.workScopeForClan(clanId);
    const taskFilter = this.taskFilterForScope(scope);
    const clanFilter = this.clanFilterForScope(scope);

    const [completedTasks, submittedInWindow, blockersOpened, blockersResolved] = await Promise.all([
      // Tasks completed inside the window (with lateness + points for quality/throughput).
      models.AssignedTask.findAll({
        where: { menteeId: inCohort, status: 'completed', completedAt: { [Op.gte]: since }, ...taskFilter },
        attributes: ['menteeId', 'isLate', 'pointsAwarded', 'completedAt']
      }),
      // Tasks submitted inside the window (an activity signal even if not yet reviewed).
      models.AssignedTask.findAll({
        where: { menteeId: inCohort, submittedAt: { [Op.gte]: since }, ...taskFilter },
        attributes: ['menteeId']
      }),
      models.Blocker.count({ where: { menteeId: inCohort, openedAt: { [Op.gte]: since }, ...clanFilter } }),
      models.Blocker.count({ where: { menteeId: inCohort, resolvedAt: { [Op.gte]: since }, ...clanFilter } }),
    ]);

    const tasksCompleted = completedTasks.length;
    const onTime = completedTasks.filter((t) => !t.isLate).length;
    const onTimeRate = tasksCompleted ? Math.round((onTime / tasksCompleted) * 100) : 0;
    const pointsEarned = completedTasks.reduce((s, t) => s + (t.pointsAwarded || 0), 0);

    // A mentee is "active" this window if they completed or submitted any task in it.
    const active = new Set();
    completedTasks.forEach((t) => active.add(t.menteeId));
    submittedInWindow.forEach((t) => active.add(t.menteeId));

    return {
      period, days,
      totalMentees: menteeIds.length,
      tasksCompleted, onTime, onTimeRate, pointsEarned,
      blockersOpened, blockersResolved,
      activeMentees: active.size,
    };
  }

  /**
   * Generate a short, sendable written summary of the mentor's cohort using
   * their configured AI connection (feature: 'summary'). We compute the metrics
   * from authoritative cohort data here, hand the model a compact factual brief,
   * and ask for a few tight paragraphs in the mentor's voice. Returns the text;
   * throws ValidationError (no data) or bubbles the AI error (no key configured).
   */
  async generateReportSummary(mentorId, period = 'week', { clanId = null } = {}) {
    const { cohort } = await this.getCohort(mentorId, { clanId });
    if (!cohort.length) throw new ValidationError('No cohort data to summarise yet.');

    const size = cohort.length;
    const round = (n) => Math.round(n);
    const avg = (sel) => (size ? cohort.reduce((s, m) => s + sel(m), 0) / size : 0);
    const avgProgress = round(avg((m) => m.absoluteProgress));
    const avgOnTime = round(avg((m) => m.onTimeRate));
    const rated = cohort.filter((m) => m.avgRating > 0);
    const avgRating = rated.length ? Number((rated.reduce((s, m) => s + m.avgRating, 0) / rated.length).toFixed(1)) : null;
    const onTrack = cohort.filter((m) => m.risk === 'low');
    const watch = cohort.filter((m) => m.risk === 'watch');
    const high = cohort.filter((m) => m.risk === 'high');
    const pending = cohort.reduce((n, m) => n + m.pendingApprovals, 0);
    const openBlockers = cohort.reduce((n, m) => n + m.openBlockers, 0);
    const top = [...cohort].sort((a, b) => (b.absoluteProgress + b.onTimeRate) - (a.absoluteProgress + a.onTimeRate)).slice(0, 3);
    const activity = await this.getPeriodActivity(mentorId, period, { clanId });

    // Cohort-wide difficulty breakdown — sum per band across all mentees.
    const totalEasy   = cohort.reduce((n, m) => n + (m.tasksEasy   || 0), 0);
    const totalMedium = cohort.reduce((n, m) => n + (m.tasksMedium || 0), 0);
    const totalHard   = cohort.reduce((n, m) => n + (m.tasksHard   || 0), 0);

    const brief = [
      `Period: the last ${activity.days} days (this ${period})`,
      `Cohort size: ${size} mentees`,
      `--- Activity this ${period} (within the window) ---`,
      `Tasks completed: ${activity.tasksCompleted} (${activity.onTime} on time, ${activity.onTimeRate}% on-time)`,
      `Active mentees: ${activity.activeMentees} of ${activity.totalMentees}`,
      `Blockers raised: ${activity.blockersOpened}; blockers resolved: ${activity.blockersResolved}`,
      `--- Current standing (as of now) ---`,
      `Average progress through programs: ${avgProgress}%`,
      `Overall on-time delivery: ${avgOnTime}%`,
      avgRating ? `Average work quality: ${avgRating}/5` : 'Average work quality: no ratings yet',
      `Task difficulty breakdown (all-time completed): ${totalEasy} easy, ${totalMedium} medium, ${totalHard} hard/expert`,
      `On track: ${onTrack.length}; to watch: ${watch.length}; at risk: ${high.length}`,
      `Pending reviews: ${pending}; open blockers: ${openBlockers}`,
      `Top performers: ${top.map((m) => `${m.name} (${round(m.absoluteProgress)}% done, ${round(m.onTimeRate)}% on time, ${(m.tasksEasy||0)}e/${(m.tasksMedium||0)}m/${(m.tasksHard||0)}h tasks)`).join('; ') || 'none'}`,
      `Needs attention: ${[...high, ...watch].map((m) => `${m.name} - ${m.riskReason || m.risk}`).join('; ') || 'none'}`,
    ].join('\n');

    const system =
      'You are an experienced mentor writing a concise weekly cohort update for your program lead. ' +
      'Write in the first person, warm but professional, 2-3 short paragraphs, no headings, no bullet ' +
      'lists, no markdown. Name specific mentees where relevant. Be honest about risks and concrete ' +
      'about what you will do next. Do not invent facts beyond the brief.';
    const prompt = `Here is the data for my cohort update. Write the update.\n\n${brief}`;

    const groqService = require('./groqService');
    const summary = await groqService.generateText({ system, prompt, feature: 'summary', userId: mentorId, temperature: 0.6, maxTokens: 600 });
    return { summary, period };
  }
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function buildSummary(row) {
  const first = (row.name || 'This mentee').split(' ')[0];
  const momentumWord = row.momentum === 'up' ? 'building' : row.momentum === 'down' ? 'slipping' : 'steady';
  const fairness = row.relativeProgress > row.absoluteProgress
    ? ` Adjusted for logged constraints they read ${row.relativeProgress}% - doing better than raw output suggests.`
    : '';
  const blockerNote = row.openBlockers
    ? ` ${row.openBlockers} open blocker${row.openBlockers > 1 ? 's' : ''} to clear.`
    : '';
  return `${first} is ${row.absoluteProgress}% through the plan with ${row.onTimeRate}% on-time delivery. Momentum is ${momentumWord}.${fairness}${blockerNote}`;
}

function buildSignals(row, counts, delays) {
  const signals = [];
  signals.push(`${row.onTimeRate}% on-time across ${counts.completed} completed task${counts.completed === 1 ? '' : 's'}`);
  const acceptedExternal = (delays || []).filter((d) => d.accepted && d.category === 'external');
  if (acceptedExternal.length) {
    const days = acceptedExternal.reduce((n, d) => n + (d.days || 0), 0);
    signals.push(`Logged ${days}d of accepted external friction - counted in their favour`);
  }
  if (row.openBlockers) signals.push(`${row.openBlockers} open blocker${row.openBlockers > 1 ? 's' : ''}`);
  if (row.pendingApprovals) signals.push(`${row.pendingApprovals} submission${row.pendingApprovals > 1 ? 's' : ''} awaiting your review`);
  signals.push(`Last active ${row.lastActive}`);
  return signals;
}

function humanizeDays(days) {
  if (days === Infinity) return 'never';
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

module.exports = new CohortService();
