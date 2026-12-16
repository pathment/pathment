const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ForbiddenError } = require('../utils/errors/errorTypes');
const { todayInZone } = require('../utils/timezone');
const { PERMISSIONS } = require('../config/permissions');
const config = require('../config/absenceCredits');
const authz = require('./authzService');
const ledger = require('./absenceCreditLedgerService');
const access = require('./absenceCreditAccessService');
const settings = require('./absenceCreditSettingsService');
const leave = require('./absenceLeaveService');
const payments = require('./absencePaymentService');
const { normGender } = require('./clanSuggest');

const { nameOf, totalsOf } = ledger.helpers;
const RECENT_REVIEWS = 10;
const ACTIVITY_PAGE = 50;
const fullName = ['id', 'firstName', 'lastName'];
const face = [...fullName, 'profilePictureUrl'];

/** Everything the three screens read. Figures come from the ledger rows, never from re-counting marks. */
class AbsenceCreditViewService {
  settingJson(s) {
    return s && {
      enabled: s.enabled, fineMinor: s.fineMinor, currency: s.currency, freeCredits: s.freeCredits, startedOn: s.startedOn, creditsFrom: s.activeFromDate,
    };
  }

  chargeJson(c) {
    return {
      id: c.id, sessionId: c.sessionId, sessionDate: c.sessionDate, quarter: c.quarter, kind: c.kind, status: c.status, active: c.active,
      amountMinor: c.amountMinor, currency: c.currency, reason: c.reason, closedAt: c.closedAt, createdAt: c.createdAt,
    };
  }

  eventJson(e) {
    return {
      id: e.id, type: e.type, text: e.text, clanName: e.clanName, menteeName: e.menteeName, actorName: e.actorName || 'Pathment', createdAt: e.createdAt,
    };
  }

  /**
   * One row per person per clan: everyone active in it, the same people Clan
   * Review shows, plus anyone paused or gone who has charges. `from`/`to` (review dates) narrow absences, collected and waived;
   * what is owed is always what is owed now.
   *
   * `genderIn(clan)` says for which clans the viewer may see gender: those whose
   * mentee records they can edit. Everywhere else it is not sent at all.
   */
  async people(clans, { from = null, to = null, genderIn = () => false } = {}) {
    if (!clans.length) return [];
    const clanIds = clans.map((c) => c.id);
    const [rules, members, charges, sent] = await Promise.all([
      models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.in]: clanIds } } }),
      models.ClanMembership.findAll({
        where: { clanId: { [Op.in]: clanIds }, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
        attributes: ['clanId', 'userId', 'status'], include: [{ model: models.User, as: 'user', attributes: [...face, 'gender'] }],
      }),
      models.AbsenceCharge.findAll({ where: { clanId: { [Op.in]: clanIds }, menteeId: { [Op.ne]: null } }, raw: true }),
      models.AbsencePayment.findAll({ where: { clanId: { [Op.in]: clanIds }, status: 'waiting' }, attributes: ['clanId', 'menteeId'], raw: true }),
    ]);
    const waiting = new Set(sent.map((p) => `${p.clanId}:${p.menteeId}`));
    const ruleOf = new Map(rules.map((r) => [r.clanId, r]));
    const clanOf = new Map(clans.map((c) => [c.id, c]));
    const today = new Map();
    for (const clan of clans) today.set(clan.id, todayInZone(await settings.timezoneOf(clan)));

    const users = new Map(members.filter((m) => m.user).map((m) => [m.userId, m.user]));
    const gone = [...new Set(charges.map((c) => c.menteeId))].filter((id) => !users.has(id));
    if (gone.length) (await models.User.findAll({ where: { id: { [Op.in]: gone } }, attributes: [...face, 'gender'] })).forEach((u) => users.set(u.id, u));

    const rows = new Map();
    const rowFor = (clanId, menteeId, name, inClan) => {
      const key = `${clanId}:${menteeId}`;
      if (!rows.has(key)) {
        const clan = clanOf.get(clanId);
        rows.set(key, {
          clanId, clanName: clan.name, programId: clan.programId, programName: clan.program?.name || null,
          menteeId, name, avatarUrl: users.get(menteeId)?.avatarThumbUrl || null,
          ...(genderIn(clan) ? { gender: normGender(users.get(menteeId)?.gender) } : {}),
          inClan, paused: !inClan && paused.has(key), paymentWaiting: waiting.has(key), absences: 0, unpaidFines: 0, used: 0, open: [], collected: [], waived: [],
        });
      }
      return rows.get(key);
    };
    members.forEach((m) => m.user && m.status === 'active' && ruleOf.has(m.clanId) && rowFor(m.clanId, m.userId, nameOf(m.user), true));
    const paused = new Set(members.filter((m) => m.status === 'paused').map((m) => `${m.clanId}:${m.userId}`));

    const inPeriod = (date) => (!from || date >= from) && (!to || date <= to);
    for (const c of charges) {
      const row = rowFor(c.clanId, c.menteeId, c.menteeName, false);
      if (c.status === 'open') {
        row.open.push(c);
        if (c.kind === 'absence') row.unpaidFines += 1;
      }
      if (c.kind === 'absence' && c.active && c.status === 'covered' && c.quarter === config.quarterOf(today.get(c.clanId))) row.used += 1;
      if (!inPeriod(String(c.sessionDate))) continue;
      if (c.kind === 'absence' && c.active) row.absences += 1;
      if (c.status === 'settled') row.collected.push(c);
      if (c.status === 'waived') row.waived.push({ ...c });
    }
    return [...rows.values()].map(({ used, open, collected, waived, ...row }) => ({
      ...row,
      creditsLeft: Math.max(0, ruleOf.get(row.clanId).freeCredits - used),
      counting: ruleOf.get(row.clanId).enabled && row.inClan,
      owed: totalsOf(open), collected: totalsOf(collected), waived: totalsOf(waived),
    }));
  }

  /** One person in one clan: their charges, payments, last reviews and log. */
  async person(clanId, menteeId) {
    const clan = await models.Clan.findByPk(clanId, { include: [{ model: models.Program, as: 'program', attributes: ['id', 'name'] }] });
    const row = clan && (await this.people([clan])).find((p) => p.menteeId === menteeId);
    if (!row) throw new NotFoundError('That person has no absence record in this clan');
    const setting = await models.AbsenceCreditSetting.findOne({ where: { clanId } });
    const [charges, settlements, events, reviews, sent] = await Promise.all([
      models.AbsenceCharge.findAll({ where: { clanId, menteeId }, order: [['session_date', 'DESC'], ['created_at', 'DESC']] }),
      models.AbsenceSettlement.findAll({ where: { clanId, menteeId }, order: [['created_at', 'DESC']] }),
      models.AbsenceEvent.findAll({ where: { clanId, menteeId }, order: [['created_at', 'DESC']], limit: 20 }),
      models.CohortReviewSession.findAll({
        where: { clanId, kind: 'review', status: 'finished', finishedAt: { [Op.ne]: null }, sessionDate: { [Op.gte]: setting.startedOn } },
        include: [{ model: models.CohortReviewEntry, as: 'entries', where: { menteeId }, required: true, attributes: ['attendance'] }],
        order: [['session_date', 'DESC']], limit: RECENT_REVIEWS,
      }),
      payments.ofPerson(clanId, menteeId),
    ]);
    const settled = new Set(charges.filter((c) => c.kind === 'refund' && c.status === 'settled').map((c) => c.refundOfId));
    const people = await this._names(settlements.map((s) => s.recordedBy));
    const byId = new Map(charges.map((c) => [c.id, c]));
    return {
      person: row, settings: this.settingJson(setting), renewsOn: config.renewsOn(todayInZone(await settings.timezoneOf(clan))),
      charges: charges.filter((c) => c.status !== 'reversed').map((c) => this.chargeJson(c)),
      settlements: settlements.map((s) => ({
        id: s.id, amountMinor: s.amountMinor, currency: s.currency, method: s.method, items: s.items, createdAt: s.createdAt, undoneAt: s.undoneAt,
        recordedBy: people.get(s.recordedBy) || 'Someone who left',
        payment: sent.find((p) => p.settlementId === s.id) || null,
        canUndo: !s.undoneAt && !s.items.some((item) => byId.has(item.chargeId) && settled.has(item.chargeId)),
      })),
      reviews: reviews.reverse().map((r) => {
        const charge = charges.find((c) => c.sessionId === r.id && c.kind === 'absence' && c.active);
        return { sessionId: r.id, sessionDate: r.sessionDate, attendance: r.entries[0].attendance, charge: charge?.status || null };
      }),
      waitingPayment: sent.find((p) => p.status === 'waiting') || null,
      activity: events.map((e) => this.eventJson(e)),
    };
  }

  async _names(ids) {
    const wanted = [...new Set(ids.filter(Boolean))];
    const users = wanted.length ? await models.User.findAll({ where: { id: { [Op.in]: wanted } }, attributes: fullName }) : [];
    return new Map(users.map((u) => [u.id, nameOf(u)]));
  }

  // ── mentor ────────────────────────────────────────────────────────────────
  /**
   * The clan, if this person may handle its mentees' money. Mentoring it is not
   * enough: core team members are mentees themselves, and a lead can take
   * mentee.manage away from a co-mentor.
   */
  async mentorClanId(user, clanId) {
    const id = await require('./cohortReviewService')._resolveClanId(user.id, clanId);
    if (!await this._canManage(user, id)) throw new ForbiddenError('You cannot manage absence credits in this clan');
    return id;
  }

  async _canManage(user, clanId) {
    return (await authz.clansWhereCan(user, PERMISSIONS.MENTEE_MANAGE)).includes(clanId);
  }

  async forMentor(user, wantedClanId) {
    const clanId = await require('./cohortReviewService')._resolveClanId(user.id, wantedClanId);
    // Clan Review is theirs to open, so this is an answer rather than an error.
    if (!await this._canManage(user, clanId)) return { canManage: false };
    const [clan, setting, status] = await Promise.all([
      models.Clan.findByPk(clanId), models.AbsenceCreditSetting.findOne({ where: { clanId } }), access.status(),
    ]);
    const limits = await settings.limits();
    return {
      canManage: true, access: status, clan: { id: clan.id, name: clan.name, kind: clan.kind },
      settings: this.settingJson(setting),
      // What one click on "Enable" would start with.
      defaults: status.status !== 'off' && !setting ? await settings.defaultsFor(clan) : null,
      currencies: Object.entries(config.CURRENCIES).map(([code, c]) => ({ code, name: c.name, defaultFineMinor: c.fine, limitMinor: limits[code] })),
      maxFreeCredits: config.MAX_FREE_CREDITS, correctionHours: config.CORRECTION_HOURS,
      currencyLocked: setting ? await models.AbsenceCharge.count({ where: { clanId, status: 'open' } }) > 0 : false,
      people: setting ? (await this.people([clan], { genderIn: () => true })).filter((p) => p.inClan || p.paymentWaiting || Object.keys(p.owed).length) : [],
      leave: setting ? await leave.waiting(clanId) : [],
      payTo: setting ? payments.detailsJson(setting) : null, maxPaymentAccounts: config.MAX_PAYMENT_ACCOUNTS,
      payments: setting ? await payments.waiting(clanId) : [],
    };
  }

  // ── mentee ────────────────────────────────────────────────────────────────
  async forMentee(user) {
    const memberships = await models.ClanMembership.findAll({
      where: { userId: user.id, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } }, attributes: ['clanId'],
    });
    const charged = await models.AbsenceCharge.findAll({ where: { menteeId: user.id, clanId: { [Op.ne]: null } }, attributes: ['clanId'], group: ['clanId'], raw: true });
    const ids = [...new Set([...memberships, ...charged].map((r) => r.clanId))];
    if (!ids.length) return { clans: [] };
    const rules = await models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.in]: ids } } });
    if (!rules.length) return { clans: [] };
    const on = await access.entitled();
    const clans = await models.Clan.findAll({ where: { id: { [Op.in]: rules.map((r) => r.clanId) } }, order: [['name', 'ASC']] });
    const out = [];
    for (const clan of clans) {
      const setting = rules.find((r) => r.clanId === clan.id);
      const row = (await this.people([clan])).find((p) => p.menteeId === user.id);
      if (!row) continue;
      // Turned off with nothing to show: the clan is not part of this page.
      if (!(on && setting.enabled) && !row.absences && !Object.keys(row.owed).length && !Object.keys(row.collected).length) continue;
      const [charges, requests, sent] = await Promise.all([
        models.AbsenceCharge.findAll({ where: { clanId: clan.id, menteeId: user.id, status: { [Op.ne]: 'reversed' } }, order: [['session_date', 'DESC'], ['created_at', 'DESC']] }),
        models.AbsenceLeaveRequest.findAll({ where: { clanId: clan.id, menteeId: user.id, status: { [Op.ne]: 'cancelled' } }, order: [['sessionDate', 'DESC']], limit: 20 }),
        payments.ofPerson(clan.id, user.id),
      ]);
      const fined = charges.some((c) => c.kind === 'absence' && c.status === 'open');
      const counting = on && row.counting;
      const { today, dates } = counting ? await leave.upcomingDates(clan) : { today: todayInZone(await settings.timezoneOf(clan)), dates: [] };
      const asked = new Set(requests.map((r) => String(r.sessionDate)));
      out.push({
        clanId: clan.id, clanName: clan.name, counting, settings: this.settingJson(setting),
        creditsLeft: row.creditsLeft, renewsOn: config.renewsOn(today), owed: row.owed,
        charges: charges.map((c) => this.chargeJson(c)),
        leave: requests.map((r) => leave.json(r)),
        leaveDates: dates.filter((d) => !asked.has(d)),
        // An account number is only for somebody who has something to pay.
        payTo: fined ? payments.detailsJson(setting) : null,
        payments: sent,
      });
    }
    return { clans: out };
  }

  // ── admin ─────────────────────────────────────────────────────────────────
  /** Clans that ever used this, inside what this admin may see. `programIds` null = all. */
  async _adminClans(programIds) {
    const rules = await models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.ne]: null } }, attributes: ['clanId'] });
    return models.Clan.findAll({
      where: { id: { [Op.in]: rules.map((r) => r.clanId) }, ...(programIds ? { programId: { [Op.in]: programIds } } : {}) },
      include: [{ model: models.Program, as: 'program', attributes: ['id', 'name'] }], order: [['name', 'ASC']],
    });
  }

  async assertAdminClan(clanId, programIds) {
    const clan = (await this._adminClans(programIds)).find((c) => c.id === clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    return clan;
  }

  /** `editable`: the programmes whose mentee records this admin may edit. Null = all. */
  async forAdmin(programIds, { from, to }, editable = []) {
    const clans = await this._adminClans(programIds);
    const rules = await models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.in]: clans.map((c) => c.id) } } });
    const ruleOf = new Map(rules.map((r) => [r.clanId, r]));
    return {
      access: await access.status(),
      clans: clans.map((c) => ({ id: c.id, name: c.name, programId: c.programId, programName: c.program?.name || null, settings: this.settingJson(ruleOf.get(c.id)) })),
      people: await this.people(clans, { from, to, genderIn: (clan) => editable === null || editable.includes(clan.programId) }),
    };
  }

  async limits() {
    const limits = await settings.limits();
    const rules = await models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.ne]: null } }, attributes: ['currency', 'fineMinor'] });
    return Object.entries(config.CURRENCIES).map(([code, c]) => ({
      code, name: c.name, limitMinor: limits[code],
      clans: rules.filter((r) => r.currency === code).length,
      highestFineMinor: Math.max(0, ...rules.filter((r) => r.currency === code).map((r) => r.fineMinor)),
    }));
  }

  async activity(programIds, { before = null } = {}) {
    const where = before ? { createdAt: { [Op.lt]: new Date(before) } } : {};
    if (programIds) where.clanId = { [Op.in]: (await this._adminClans(programIds)).map((c) => c.id) };
    const rows = await models.AbsenceEvent.findAll({ where, order: [['created_at', 'DESC']], limit: ACTIVITY_PAGE + 1 });
    return { events: rows.slice(0, ACTIVITY_PAGE).map((e) => this.eventJson(e)), more: rows.length > ACTIVITY_PAGE };
  }
}

module.exports = new AbsenceCreditViewService();
