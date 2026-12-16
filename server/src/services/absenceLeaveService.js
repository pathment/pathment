const { Op } = require('sequelize');
const { sequelize, models } = require('../db');
const { NotFoundError, ValidationError, ForbiddenError } = require('../utils/errors/errorTypes');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { nextOccurrences } = require('../utils/reviewRecurrence');
const { todayInZone } = require('../utils/timezone');
const ledger = require('./absenceCreditLedgerService');
const access = require('./absenceCreditAccessService');
const settings = require('./absenceCreditSettingsService');

const { fail, nameOf, dayText } = ledger.helpers;
const UPCOMING = 8;

/**
 * Asking to miss a review before it happens. Approving it marks the person
 * excused in that review, now or when the review is created later, and the
 * ledger never charges a date with an approved leave.
 */
class AbsenceLeaveService {
  json(row) {
    return {
      id: row.id, clanId: row.clanId, clanName: row.clan?.name, menteeId: row.menteeId,
      menteeName: row.mentee ? nameOf(row.mentee) : undefined, menteeAvatarUrl: row.mentee?.avatarThumbUrl || null,
      sessionDate: row.sessionDate, reason: row.reason, status: row.status, decidedAt: row.decidedAt, createdAt: row.createdAt,
    };
  }

  async _clanFor(menteeId, clanId) {
    const member = await models.ClanMembership.findOne({ where: { clanId, userId: menteeId, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } } });
    if (!member) throw new ForbiddenError('You are not a mentee in this clan');
    const setting = await models.AbsenceCreditSetting.findOne({ where: { clanId, enabled: true } });
    if (!setting) throw fail('ABSENCE_CREDITS_OFF', 'This clan does not use absence credits');
    return models.Clan.findByPk(clanId);
  }

  /** The dates someone can ask for: what is scheduled, minus what has finished. */
  async upcomingDates(clan) {
    const today = todayInZone(await settings.timezoneOf(clan));
    const [schedules, sessions] = await Promise.all([
      models.ReviewSchedule.findAll({ where: { clanId: clan.id, active: true } }),
      models.CohortReviewSession.findAll({ where: { clanId: clan.id, kind: 'review', sessionDate: { [Op.gte]: today } }, attributes: ['sessionDate', 'status'] }),
    ]);
    const dates = new Set(sessions.filter((s) => s.status !== 'finished').map((s) => String(s.sessionDate)));
    for (const schedule of schedules) nextOccurrences(schedule, new Date(), UPCOMING).forEach((o) => dates.add(o.dateStr));
    const finished = new Set(sessions.filter((s) => s.status === 'finished').map((s) => String(s.sessionDate)));
    return { today, dates: [...dates].filter((d) => !finished.has(d)).sort().slice(0, UPCOMING) };
  }

  async request(user, { clanId, sessionDate, reason }) {
    await access.assertEntitled();
    const clan = await this._clanFor(user.id, clanId);
    const why = String(reason || '').trim().slice(0, 500);
    if (!why) throw new ValidationError('Say why you need leave');
    const { dates } = await this.upcomingDates(clan);
    if (!dates.includes(String(sessionDate))) throw fail('ABSENCE_LEAVE_DATE', 'Choose one of the coming reviews', 400);
    let row;
    try {
      row = await models.AbsenceLeaveRequest.create({ clanId, menteeId: user.id, sessionDate, reason: why, status: 'pending' });
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') throw fail('ABSENCE_LEAVE_EXISTS', 'You already asked for leave on this date');
      throw error;
    }
    const mentors = await models.ClanMembership.findAll({ where: { clanId, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: 'active' }, attributes: ['userId'] });
    await this._tell(NOTIFICATION_EVENTS.ABSENCE_LEAVE_REQUESTED, [...new Set([clan.leadMentorId, ...mentors.map((m) => m.userId)])].filter((id) => id && id !== user.id), {
      title: `${nameOf(user)} asks for leave on ${dayText(sessionDate)}`, message: `Reason: ${why}`,
      actionUrl: '/mentor/review', actionLabel: 'Open Clan Review', relatedEntityId: row.id, clanId,
    });
    return this.json(row);
  }

  async cancel(user, id) {
    const [changed] = await models.AbsenceLeaveRequest.update({ status: 'cancelled' }, { where: { id, menteeId: user.id, status: 'pending' } });
    if (!changed) throw fail('ABSENCE_LEAVE_DECIDED', 'Only a request that is still waiting can be withdrawn');
    return { cancelled: true };
  }

  async waiting(clanId) {
    const rows = await models.AbsenceLeaveRequest.findAll({
      where: { clanId, status: 'pending' }, order: [['sessionDate', 'ASC'], ['created_at', 'ASC']],
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }],
    });
    return rows.map((r) => this.json(r));
  }

  async decide(user, { clanId, id, approved }) {
    const row = await models.AbsenceLeaveRequest.findOne({ where: { id, clanId } });
    if (!row) throw new NotFoundError('Leave request not found');
    ledger.assertNotOwn(user, row.menteeId);
    const status = approved ? 'approved' : 'declined';
    const session = await sequelize.transaction(async (transaction) => {
      const [changed] = await models.AbsenceLeaveRequest.update(
        { status, decidedBy: user.id, decidedAt: new Date() }, { where: { id, status: 'pending' }, transaction },
      );
      if (!changed) throw fail('ABSENCE_LEAVE_DECIDED', 'This request was already answered or withdrawn');
      if (!approved) return null;
      const found = await models.CohortReviewSession.findOne({ where: { clanId, kind: 'review', sessionDate: row.sessionDate }, order: [['created_at', 'DESC']], transaction });
      if (found) {
        const [entry] = await models.CohortReviewEntry.findOrCreate({
          where: { sessionId: found.id, menteeId: row.menteeId }, defaults: { sessionId: found.id, menteeId: row.menteeId, status: 'pending' }, transaction,
        });
        // They came after all: what happened wins over what was planned.
        if (entry.attendance !== 'present') await entry.update({ attendance: 'excused' }, { transaction });
      }
      return found;
    });
    if (session) await ledger.markChanged(session, row.menteeId, user);
    const [clan, mentee] = await Promise.all([models.Clan.findByPk(clanId, { attributes: ['id', 'name'] }), models.User.findByPk(row.menteeId, { attributes: ['id', 'firstName', 'lastName'] })]);
    const date = dayText(row.sessionDate);
    await models.AbsenceEvent.create({
      clanId, clanName: clan.name, menteeId: row.menteeId, menteeName: nameOf(mentee), actorId: user.id, actorName: nameOf(user),
      type: approved ? 'leave_approved' : 'leave_declined', text: `Leave for ${date} ${status}`,
    });
    await this._tell(NOTIFICATION_EVENTS.ABSENCE_LEAVE_DECIDED, [row.menteeId], {
      title: `${clan.name}: leave ${status} for ${date}`,
      message: approved ? `${nameOf(user)} approved your leave. You are excused and no credit is used.` : `${nameOf(user)} declined your leave request. Missing this review will count as an absence.`,
      actionUrl: '/mentee/absence-credits', actionLabel: 'See absence credits', relatedEntityId: row.id, clanId,
    });
    return { ...this.json(row), status };
  }

  /** Approved leave, written into a review's empty marks. Called whenever a review's roster is filled in. */
  async applyTo(session) {
    if (!session?.clanId) return;
    const rows = await models.AbsenceLeaveRequest.findAll({
      where: { clanId: session.clanId, sessionDate: String(session.sessionDate), status: 'approved' }, attributes: ['menteeId'],
    });
    if (!rows.length) return;
    await models.CohortReviewEntry.update({ attendance: 'excused' }, {
      where: { sessionId: session.id, menteeId: { [Op.in]: rows.map((r) => r.menteeId) }, attendance: null },
    });
  }

  async _tell(eventKey, userIds, payload) {
    if (!userIds.length) return;
    await require('./notificationOrchestrator').dispatch({
      eventKey, recipients: userIds.map((userId) => ({ userId })), payload: { relatedEntityType: 'absence_leave', ...payload },
    }).catch((error) => console.error('[absenceCredits] leave notice failed:', error.message));
  }
}

module.exports = new AbsenceLeaveService();
