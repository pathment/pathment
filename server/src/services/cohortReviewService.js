const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ForbiddenError, ValidationError } = require('../utils/errors/errorTypes');
const { todayInZone } = require('../utils/timezone');
const { createAuditLog } = require('../utils/auditContext');
const cohortService = require('./cohortService');
const authzService = require('./authzService');
const mentorshipPauseService = require('./mentorshipPauseService');
const lockService = require('./cohortReviewLockService');
const clanLifecycleService = require('./clanLifecycleService');
const { isProgrammeClan } = require('../config/clanKinds');
const absenceLedger = require('./absenceCreditLedgerService');
const absenceLeaveService = require('./absenceLeaveService');

/**
 * Only daily reviews are made and shown here. Older discussion and presentation
 * sessions (the rubric-scored ones, since replaced by chat group discussions
 * and video presentation tasks) stay in the table but are never read as a review.
 */
const REVIEW = { kind: 'review' };

/**
 * cohortReviewService - dated, saved, editable cohort-review sessions.
 *
 * A session is one pass a mentor makes over their cohort on a given LOCAL date
 * (their timezone). Each mentee gets an entry carrying attendance
 * (present/absent/excused) and a workflow status (pending/reviewed/deferred).
 * Sessions can be finished, reopened, browsed as history, and edited later.
 *
 * Replaces the old ephemeral flow where only "today's" attendance survived (on
 * meeting_notes) and seen/deferred lived in browser memory.
 */
class CohortReviewService {
  async _mentorTz(mentorId) {
    const s = await models.UserSettings.findOne({ where: { userId: mentorId }, attributes: ['timezone'] });
    return s?.timezone || 'UTC';
  }

  _entryJson(e) {
    return {
      id: e.id,
      menteeId: e.menteeId,
      attendance: e.attendance,
      status: e.status,
      note: e.note,
      mentee: e.mentee ? { id: e.mentee.id, name: `${e.mentee.firstName || ''} ${e.mentee.lastName || ''}`.trim() } : null,
    };
  }

  async _withEntries(session) {
    const entries = await models.CohortReviewEntry.findAll({
      where: { sessionId: session.id },
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName'] }],
      order: [['created_at', 'ASC']],
    });

    return { ...session.toJSON(), entries: entries.map((e) => this._entryJson(e)) };
  }

  /**
   * Ensure an entry exists for every current cohort mentee who had ALREADY JOINED
   * by this session's date (the cohort may have grown). A mentee who joined the
   * clan/system after a meeting was held is intentionally left off that older
   * session — they couldn't have attended it, so they shouldn't show as absent.
   * Also clears any stale "phantom" entries for a late-joiner that a previous
   * (pre-fix) reconcile created — but only ones the mentor never touched.
   */
  async _reconcileEntries(session) {
    const clan = session.clanId && await models.Clan.findByPk(session.clanId);
    if (isProgrammeClan(clan) && clan?.frozenAt) return;
    // Clan-scoped: the cohort is everyone in THIS session's clan, so a lead and
    // a co-mentor of the clan reconcile to the exact same mentee set.
    const [menteeIds, joinDates] = await Promise.all([
      cohortService.resolveMenteeIdsForClan(session.clanId),
      cohortService.menteeJoinDatesForClan(session.clanId),
    ]);
    const sessionDate = String(session.sessionDate); // 'YYYY-MM-DD'
    const joinedBySession = (id) => {
      const d = joinDates.get(id);
      if (!d) return true; // unknown join date → don't hide them
      return new Date(d).toISOString().slice(0, 10) <= sessionDate;
    };
    const eligible = menteeIds.filter(joinedBySession);
    const eligibleSet = new Set(eligible);

    const existing = await models.CohortReviewEntry.findAll({
      where: { sessionId: session.id },
      attributes: ['id', 'menteeId', 'attendance', 'status', 'note'],
    });
    const have = new Set(existing.map((e) => e.menteeId));

    const missing = eligible.filter((id) => !have.has(id));
    if (missing.length) {
      await models.CohortReviewEntry.bulkCreate(missing.map((menteeId) => ({ sessionId: session.id, menteeId, status: 'pending' })));
    }

    // Remove untouched entries for mentees who hadn't joined by this date (safe:
    // never deletes one the mentor actually marked — attendance/note/non-pending).
    const phantomIds = existing
      .filter((e) => !eligibleSet.has(e.menteeId) && !e.attendance && e.status === 'pending' && !e.note)
      .map((e) => e.id);
    if (phantomIds.length) {
      await models.CohortReviewEntry.destroy({ where: { id: { [Op.in]: phantomIds } } });
    }
    await absenceLeaveService.applyTo(session);
  }

  /**
   * Resolve which clan a request operates on. A mentor mentors one or more
   * clans (lead / co / cross-clan cover). If `clanId` is given it must be one of
   * them; otherwise we default to their (first) mentored clan. Cohort review is
   * per-clan, so there is always exactly one target clan.
   */
  async _resolveClanId(mentorId, clanId) {
    const clanIds = await authzService.mentoredClanIds(mentorId);
    if (!clanIds.length) throw new ForbiddenError('You do not mentor any clan');
    if (clanId) {
      if (!clanIds.includes(clanId)) throw new ForbiddenError('You do not mentor this clan');
      return clanId;
    }
    return clanIds[0];
  }

  /** Today's session for this clan (in the mentor's timezone), creating one if needed. */
  async getOrCreateToday(mentorId, clanId) {
    const resolvedClanId = await this._resolveClanId(mentorId, clanId);
    const tz = await this._mentorTz(mentorId);
    const today = todayInZone(tz);
    let session = await models.CohortReviewSession.findOne({
      where: { clanId: resolvedClanId, sessionDate: today, ...REVIEW },
      order: [['created_at', 'DESC']],
    });
    if (!session) {
      session = await models.CohortReviewSession.create({ mentorId, clanId: resolvedClanId, sessionDate: today, status: 'in_progress', ...REVIEW });
    }
    await this._reconcileEntries(session);
    return this._withEntries(session);
  }

  /**
   * Today's session WITHOUT creating one. Returns { session, today, clanId } —
   * session is null until someone takes a real action (then the client POSTs to
   * create). This is what stops "just opening the page" from leaving a phantom
   * session. The session is shared by everyone who mentors the clan.
   */
  async getTodayOrNull(mentorId, clanId) {
    const resolvedClanId = await this._resolveClanId(mentorId, clanId);
    const tz = await this._mentorTz(mentorId);
    const today = todayInZone(tz);
    const session = await models.CohortReviewSession.findOne({
      where: { clanId: resolvedClanId, sessionDate: today, ...REVIEW },
      order: [['created_at', 'DESC']],
    });
    if (!session) return { session: null, today, clanId: resolvedClanId };
    await this._reconcileEntries(session);
    return { session: await this._withEntries(session), today, clanId: resolvedClanId };
  }

  /** Full history (newest first) for a clan, with attendance/progress counts. */
  async listSessions(mentorId, clanId) {
    const resolvedClanId = await this._resolveClanId(mentorId, clanId);
    const all = await models.CohortReviewSession.findAll({
      where: { clanId: resolvedClanId, ...REVIEW },
      order: [['session_date', 'DESC'], ['created_at', 'DESC']],
    });
    // History = PAST reviews. A recurring schedule pre-creates the next couple
    // weeks of sessions (14-day horizon), so without this the history is polluted
    // with future placeholder dates (e.g. "Aug 11" while it's Jul 29). Drop any
    // future-dated session that never actually ran (no live call, no entries yet).
    const tz = await this._mentorTz(mentorId);
    const today = todayInZone(tz); // 'YYYY-MM-DD' in the mentor's zone
    const preFilterIds = all.map((s) => s.id);
    const anyEntries = preFilterIds.length
      ? new Set((await models.CohortReviewEntry.findAll({ where: { sessionId: { [Op.in]: preFilterIds } }, attributes: ['sessionId'], raw: true })).map((e) => e.sessionId))
      : new Set();
    const sessions = all.filter((s) => {
      const isFuture = String(s.sessionDate) > today;
      const everRan = !!s.meetingStartedAt || !!s.finishedAt || anyEntries.has(s.id);
      return !isFuture || everRan; // keep past/today always; keep future only if it actually ran
    });
    const ids = sessions.map((s) => s.id);
    const entries = ids.length
      ? await models.CohortReviewEntry.findAll({ where: { sessionId: { [Op.in]: ids } }, attributes: ['sessionId', 'attendance', 'status'] })
      : [];
    const bySession = {};
    const blank = () => ({ total: 0, present: 0, absent: 0, excused: 0, reviewed: 0, deferred: 0 });
    entries.forEach((e) => {
      const b = (bySession[e.sessionId] = bySession[e.sessionId] || blank());
      b.total++;
      if (e.attendance) b[e.attendance] = (b[e.attendance] || 0) + 1;
      if (e.status === 'reviewed') b.reviewed++;
      if (e.status === 'deferred') b.deferred++;
    });
    return sessions.map((s) => ({ ...s.toJSON(), counts: bySession[s.id] || blank() }));
  }

  /**
   * Anyone who mentors the session's clan (lead / co-mentor / cover) may view and
   * edit it — that's the whole point of clan-scoping. Replaces the old
   * "only the creating mentor" ownership check.
   */
  async _canAccess(mentorId, sessionId) {
    const session = await models.CohortReviewSession.findByPk(sessionId);
    if (!session) throw new NotFoundError('Review session not found');
    const clanIds = await authzService.mentoredClanIds(mentorId);
    // Legacy sessions with no clan fall back to creator-only access.
    if (!session.clanId) {
      if (session.mentorId !== mentorId) throw new ForbiddenError('This review session belongs to another mentor');
      return session;
    }
    if (!clanIds.includes(session.clanId)) throw new ForbiddenError('You do not mentor this clan');
    return session;
  }

  async getSession(mentorId, sessionId) {
    const session = await this._canAccess(mentorId, sessionId);
    await this._reconcileEntries(session);
    return this._withEntries(session);
  }

  async createSession(mentorId, { date, title, clanId } = {}) {
    const resolvedClanId = await this._resolveClanId(mentorId, clanId);
    await clanLifecycleService.assertClanWritable(resolvedClanId);
    const tz = await this._mentorTz(mentorId);
    const sessionDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : todayInZone(tz);

    // One review per clan per day: reuse an existing one rather than duplicating.
    let session = await models.CohortReviewSession.findOne({
      where: { clanId: resolvedClanId, sessionDate, ...REVIEW },
      order: [['created_at', 'DESC']],
    });

    if (!session) {
      session = await models.CohortReviewSession.create({
        mentorId,
        clanId: resolvedClanId,
        sessionDate,
        title: (title || '').trim().slice(0, 150) || null,
        status: 'in_progress',
        ...REVIEW,
      });
    }
    await this._reconcileEntries(session);
    return this._withEntries(session);
  }

  async updateSession(mentorId, sessionId, updates = {}) {
    const session = await this._canAccess(mentorId, sessionId);
    await clanLifecycleService.assertClanWritable(session.clanId);
    if (updates.title !== undefined) session.title = String(updates.title || '').trim().slice(0, 150) || null;
    if (updates.note !== undefined) session.note = updates.note || null;
    const date = updates.sessionDate !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(String(updates.sessionDate)) ? String(updates.sessionDate) : null;
    if (date && date !== String(session.sessionDate)) {
      // Absence charges are dated too, so they move in the same transaction.
      await absenceLedger.moveReview(session, date, (transaction) => {
        session.sessionDate = date;
        return session.save({ transaction });
      });
    } else {
      await session.save();
    }
    return this._withEntries(session);
  }

  /** Upsert a mentee's attendance / status / note within a session. */
  async setEntry(mentorId, sessionId, menteeId, patch = {}) {
    const session = await this._canAccess(mentorId, sessionId);
    await clanLifecycleService.assertClanWritable(session.clanId);
    let entry = await models.CohortReviewEntry.findOne({ where: { sessionId: session.id, menteeId } });
    if (!entry) entry = await models.CohortReviewEntry.create({ sessionId: session.id, menteeId, status: 'pending' });

    if (patch.attendance !== undefined) {
      if (patch.attendance !== null && !['present', 'absent', 'excused'].includes(patch.attendance)) {
        throw new ValidationError('invalid attendance status');
      }
      // In a clan with fines, a co-mentor who is also a mentee there cannot
      // excuse themselves out of one.
      if (mentorId === menteeId && await models.AbsenceCreditSetting.count({ where: { clanId: session.clanId } })) {
        absenceLedger.assertNotOwn({ id: mentorId }, menteeId);
      }
      if (patch.attendance !== entry.attendance) await absenceLedger.assertCanChangeCharged(session, mentorId, menteeId);
      entry.attendance = patch.attendance;
    }
    if (patch.status !== undefined) {
      if (!['pending', 'reviewed', 'deferred'].includes(patch.status)) throw new ValidationError('invalid entry status');
      entry.status = patch.status;
    }
    if (patch.note !== undefined) entry.note = patch.note || null;
    await entry.save();
    if (patch.attendance !== undefined) {
      const marker = await models.User.findByPk(mentorId, { attributes: ['id', 'firstName', 'lastName'] });
      await absenceLedger.markChanged(session, menteeId, marker);
    }

    // Re-engagement: marking a paused mentee present means they came back.
    if (patch.attendance === 'present') {
      mentorshipPauseService.autoResumeIfPaused(menteeId, 'attended a review', session.clanId).catch(() => {});
    }

    const fresh = await models.CohortReviewEntry.findByPk(entry.id, {
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName'] }],
    });
    return this._entryJson(fresh);
  }

  /**
   * Notify absent mentees when a cohort review session is completed.
   * Sends an automated email and in-app check-in message.
   */
  async _notifyAbsentMentees(session) {
    if (!session || !session.id) return;
    try {
      await this._reconcileEntries(session);
      const absentEntries = await models.CohortReviewEntry.findAll({
        where: {
          sessionId: session.id,
          [Op.or]: [{ attendance: 'absent' }, { attendance: null }],
        },
        include: [{ model: models.User, as: 'mentee', attributes: ['id', 'email', 'firstName', 'lastName'] }],
      });

      if (!absentEntries.length) return;

      const clan = session.clanId ? await models.Clan.findByPk(session.clanId, { attributes: ['name'] }) : null;
      const clanName = clan?.name || 'your clan';

      const notificationOrchestrator = require('./notificationOrchestrator');
      const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');

      for (const entry of absentEntries) {
        if (!entry.menteeId) continue;
        const menteeName = entry.mentee?.firstName || 'Mentee';
        await notificationOrchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.REVIEW_REMINDER,
          recipients: [{ userId: entry.menteeId, email: entry.mentee?.email }],
          payload: {
            title: `We missed you at today's review!`,
            message: `Hi ${menteeName}, you were missed during today's cohort review session for ${clanName}. Be sure to check your dashboard and stay on track for the next session!`,
            actionUrl: '/mentee/dashboard',
            actionLabel: 'View Dashboard',
            relatedEntityType: 'review_session',
          },
          channelOverrides: { inApp: true, email: true },
        }).catch((e) => console.error(`[review] absent notify failed for mentee ${entry.menteeId}:`, e.message));
      }
    } catch (err) {
      console.error('[review] _notifyAbsentMentees failed (non-fatal):', err.message);
    }
  }

  async finishSession(mentorId, sessionId) {
    const session = await this._canAccess(mentorId, sessionId);
    await clanLifecycleService.assertClanWritable(session.clanId);
    session.status = 'finished';
    session.finishedAt = new Date();
    await session.save();
    this._notifyAbsentMentees(session).catch(() => {});
    return this._withEntries(session);
  }

  /**
   * Close reviews nobody pressed Finish on, once their day is over.
   *
   * Most mentors run the review and simply leave: the session stayed
   * "in progress" for ever, and everything that reads finished reviews only
   * (certificates' attendance among them) never counted it. A day is over
   * everywhere 36 hours after it starts in UTC (UTC-12 is the last to end),
   * so anything dated on or before that is safe to close.
   *
   * Only sessions where something was recorded are closed: an untouched
   * session (a scheduled occurrence nobody ran) would otherwise turn into a
   * "held" review that every mentee missed. A live call is left alone, and
   * nobody is emailed: "we missed you today" a day late helps no one.
   */
  async closeStaleSessions(now = new Date()) {
    const cutoff = new Date(now.getTime() - 36 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const stale = await models.CohortReviewSession.findAll({
      where: {
        ...REVIEW,
        status: 'in_progress',
        sessionDate: { [Op.lte]: cutoff },
        [Op.not]: { meetingStartedAt: { [Op.ne]: null }, meetingEndedAt: null },
      },
      include: [{ model: models.CohortReviewEntry, as: 'entries', attributes: ['attendance', 'status'] }],
    });
    const worked = stale.filter((s) => (s.entries || []).some((e) => e.attendance || (e.status && e.status !== 'pending')));
    if (!worked.length) return 0;
    const [closed] = await models.CohortReviewSession.update(
      { status: 'finished', finishedAt: now },
      { where: { id: { [Op.in]: worked.map((s) => s.id) }, status: 'in_progress' } },
    );
    return closed;
  }

  async reopenSession(mentorId, sessionId) {
    // The session is resolved FIRST so the lock can be asked about the clan
    // it belongs to — the lock is per programme or clan now, not one flag for
    // the whole organisation. `_canAccess` is the ownership check, so running
    // it first also means a mentor who may not touch this session is told
    // that, rather than told it is locked.
    const session = await this._canAccess(mentorId, sessionId);
    await lockService.assertCanDelete(mentorId, session.clanId);
    await clanLifecycleService.assertClanWritable(session.clanId);
    session.status = 'in_progress';
    session.finishedAt = null;
    await session.save();
    return this._withEntries(session);
  }

  async deleteSession(mentorId, sessionId) {
    const session = await this._canAccess(mentorId, sessionId);
    await lockService.assertCanDelete(mentorId, session.clanId);
    await clanLifecycleService.assertClanWritable(session.clanId);
    await absenceLedger.assertCanChangeCharged(session, mentorId);
    const remover = await models.User.findByPk(mentorId, { attributes: ['id', 'firstName', 'lastName'] });
    await absenceLedger.removeReview(session, remover, async (transaction) => {
      await models.CohortReviewEntry.destroy({ where: { sessionId: session.id }, transaction });
      await session.destroy({ transaction });
    });
    createAuditLog({
      userId: mentorId,
      action: 'REVIEW_SESSION_DELETED',
      entityType: 'cohort_review_session',
      entityId: sessionId,
      newValues: { mentorId, sessionId, deletedAt: new Date() },
    }).catch(() => {});
    return { deleted: true };
  }
}

module.exports = new CohortReviewService();
