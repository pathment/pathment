const { Op } = require('sequelize');
const { sequelize, models } = require('../db');
const AppError = require('../utils/errors/AppError');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const { todayInZone } = require('../utils/timezone');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { PERMISSIONS } = require('../config/permissions');
const config = require('../config/absenceCredits');
const { absencePayEmail } = require('../utils/absencePayEmail');

const { quarterOf, renewsOn, formatMoney } = config;
const HOUR = 3600000;
const PATHMENT = { id: null, name: 'Pathment' };

const fail = (code, message, status = 409) => new AppError(message, status, code);
const nameOf = (user) => [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || 'Unknown';
const firstName = (name) => String(name).split(' ')[0];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayText = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** [{ amountMinor, currency }] → { PKR: 50000 }. Currencies are never added together. */
function totalsOf(rows) {
  const totals = {};
  for (const row of rows) {
    if (row.amountMinor) totals[row.currency] = (totals[row.currency] || 0) + row.amountMinor;
  }
  for (const currency of Object.keys(totals)) if (!totals[currency]) delete totals[currency];
  return totals;
}
const totalsText = (totals) => Object.keys(totals).sort().map((c) => formatMoney(totals[c], c)).join(' and ') || 'nothing';

/**
 * Absence credits: the money rules. Every charge, reversal, payment and refund
 * goes through here, and nothing else writes absence_charges/absence_settlements.
 *
 * How it stays right:
 *  - Every change takes a row lock on the clan's settings first, so two people
 *    pressing a button, or a button and the hourly pass, go one after the other.
 *  - Charging is a RECONCILE, not an event: it compares the marks in finished
 *    reviews with the charges that exist and writes only the difference. Running
 *    it twice changes nothing, and a missed run is made up by the next one.
 *  - A partial unique index allows one active charge per person per review.
 *  - Notices go out after the commit, so nobody is told about a change that
 *    was rolled back.
 */
class AbsenceCreditLedgerService {
  actor(user) {
    return user ? { id: user.id, name: nameOf(user) } : PATHMENT;
  }

  // ── the locked unit of work ───────────────────────────────────────────────
  /** Run `work` holding the clan's lock. Resolves to null when the clan never used absence credits. */
  async _withClan(clanId, work) {
    const notices = [];
    const result = await sequelize.transaction(async (transaction) => {
      const setting = clanId && await models.AbsenceCreditSetting.findOne({
        where: { clanId }, transaction, lock: transaction.LOCK.UPDATE,
      });
      if (!setting) return null;
      const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'name'], transaction });
      return work({ transaction, setting, clan, notices });
    });
    await this._deliver(notices);
    return result;
  }

  async _deliver(notices) {
    const orchestrator = require('./notificationOrchestrator');
    for (const notice of notices) {
      const userId = notice.userId || notice.menteeId;
      if (!userId) continue;
      await orchestrator.dispatch({
        eventKey: notice.eventKey || NOTIFICATION_EVENTS.ABSENCE_CREDITS_UPDATE,
        recipients: [{ userId }],
        payload: {
          title: notice.title, message: notice.message, clanId: notice.clanId, ...notice.email,
          actionUrl: notice.actionUrl || '/mentee/absence-credits', actionLabel: notice.actionLabel || 'See absence credits',
          relatedEntityType: 'absence_event', relatedEntityId: notice.eventId || null,
        },
      }).catch((error) => console.error('[absenceCredits] notice failed:', error.message));
    }
  }

  async _event(ctx, { type, text, person = null, actor = PATHMENT, charge = null, settlement = null, amountMinor = null, currency = null }) {
    const event = await models.AbsenceEvent.create({
      clanId: ctx.clan.id, clanName: ctx.clan.name,
      menteeId: person?.id || null, menteeName: person?.name || null,
      actorId: actor.id, actorName: actor.name,
      type, text: text.slice(0, 500),
      chargeId: charge?.id || null, settlementId: settlement?.id || null, amountMinor, currency,
    }, { transaction: ctx.transaction });
    ctx.eventId = event.id;
  }

  /**
   * Tell the mentee about the event just logged. The notice carries that EVENT's
   * id, never the charge's or payment's: notices sharing an id are treated as
   * repeats and dropped, so "payment undone" would vanish behind "payment recorded".
   */
  _notify(ctx, person, title, message) {
    ctx.notices.push({ menteeId: person.id, title, message: `Hi ${firstName(person.name)}, ${message}`, clanId: ctx.clan.id, eventId: ctx.eventId });
  }

  /** A new fine. The email also has the account and the steps; the bell and the phone only say where to look. */
  _notifyFine(ctx, person, title, message, owed) {
    this._notify(ctx, person, title, message);
    const notice = ctx.notices[ctx.notices.length - 1];
    // A refund still owed to them can cover the fine: then there is nothing to send.
    const amounts = Object.values(owed);
    if (amounts.length && amounts.every((n) => n > 0)) notice.email = absencePayEmail({ message: notice.message, owed: totalsText(owed), setting: ctx.setting });
    if (notice.email) notice.message += ' Open absence credits to see where to pay and to send your payment.';
  }

  async creditsLeft(ctx, menteeId, date) {
    const used = await models.AbsenceCharge.count({
      where: { clanId: ctx.clan.id, menteeId, kind: 'absence', status: 'covered', active: true, quarter: quarterOf(date) },
      transaction: ctx.transaction,
    });
    return Math.max(0, ctx.setting.freeCredits - used);
  }

  async _owed(ctx, menteeId) {
    return totalsOf(await models.AbsenceCharge.findAll({
      where: { clanId: ctx.clan.id, menteeId, status: 'open' }, transaction: ctx.transaction,
    }));
  }

  // ── charging ──────────────────────────────────────────────────────────────
  async _post(ctx, session, person, actor) {
    const { setting, clan, transaction } = ctx;
    const date = String(session.sessionDate);

    // Paid, then excused, then marked absent again: take the refund back rather
    // than ask for the same money twice.
    const refund = await models.AbsenceCharge.findOne({
      where: { sessionId: session.id, menteeId: person.id, kind: 'refund', status: 'open' },
      order: [['created_at', 'DESC']], transaction,
    });
    const paid = refund && await models.AbsenceCharge.findByPk(refund.refundOfId, { transaction });
    if (paid) {
      await refund.update({ status: 'reversed', active: false, closedAt: new Date(), reason: 'Marked absent again' }, { transaction });
      await paid.update({ active: true }, { transaction });
      await this._event(ctx, { type: 'refund_cancelled', person, actor, charge: paid, text: `Marked absent again on ${dayText(date)}, refund of ${formatMoney(paid.amountMinor, paid.currency)} cancelled` });
      this._notify(ctx, person, `${clan.name}: refund cancelled`, `the review on ${dayText(date)} counts as missed again, so the refund of ${formatMoney(paid.amountMinor, paid.currency)} was cancelled. You already paid for it, so nothing more is owed for that review.`);
      return;
    }

    const left = await this.creditsLeft(ctx, person.id, date);
    const covered = left > 0;
    const charge = await models.AbsenceCharge.create({
      clanId: clan.id, clanName: clan.name, menteeId: person.id, menteeName: person.name,
      sessionId: session.id, sessionDate: date, quarter: quarterOf(date),
      kind: 'absence', status: covered ? 'covered' : 'open', active: true,
      amountMinor: covered ? 0 : setting.fineMinor, priceMinor: setting.fineMinor, currency: setting.currency,
    }, { transaction });

    if (covered) {
      await this._event(ctx, { type: 'credit_used', person, actor, charge, text: `Credit used for ${dayText(date)}, ${left - 1} left` });
      this._notify(ctx, person, `${clan.name}: absence credit used, ${left - 1} left`, `you missed the ${clan.name} review on ${dayText(date)}. One free credit covered it, so nothing is owed. You have ${left - 1} left until ${dayText(renewsOn(date))}.`);
      return;
    }
    const fine = formatMoney(setting.fineMinor, setting.currency);
    await this._event(ctx, { type: 'fine_added', person, actor, charge, amountMinor: charge.amountMinor, currency: charge.currency, text: `Fine of ${fine} added for ${dayText(date)}` });
    const owed = await this._owed(ctx, person.id);
    this._notifyFine(ctx, person, `${clan.name}: ${fine} added for a missed review`, `you missed the ${clan.name} review on ${dayText(date)} and had no free credits left, so ${fine} was added. In this clan you now owe ${totalsText(owed)}. If this looks wrong, tell your mentor.`, owed);
  }

  /** The absence no longer counts. What was paid becomes a refund; a used credit goes back. */
  async _reverse(ctx, charge, actor, why) {
    const { transaction, clan } = ctx;
    const person = { id: charge.menteeId, name: charge.menteeName };
    const date = dayText(charge.sessionDate);
    const was = charge.status;

    if (was === 'settled') {
      await charge.update({ active: false }, { transaction });
      const refund = await models.AbsenceCharge.create({
        clanId: clan.id, clanName: clan.name, menteeId: person.id, menteeName: person.name,
        sessionId: charge.sessionId, sessionDate: charge.sessionDate, quarter: charge.quarter,
        kind: 'refund', status: 'open', active: true, refundOfId: charge.id,
        amountMinor: -charge.amountMinor, priceMinor: charge.priceMinor, currency: charge.currency,
      }, { transaction });
      const money = formatMoney(charge.amountMinor, charge.currency);
      await this._event(ctx, { type: 'refund_due', person, actor, charge: refund, amountMinor: refund.amountMinor, currency: refund.currency, text: `${why}: ${date} was already paid, refund of ${money} due` });
      this._notify(ctx, person, `${clan.name}: you are due ${money} back`, `the review on ${date} no longer counts as missed. You had already paid ${money} for it, so your mentor owes you that back.`);
      return;
    }

    await charge.update({ status: 'reversed', active: false, reason: why, closedAt: new Date() }, { transaction });
    await this._event(ctx, { type: 'charge_reversed', person, actor, charge, text: `${why}: charge for ${date} removed` });
    this._notify(ctx, person, `${clan.name}: ${date} no longer counts`, was === 'covered'
      ? `the review on ${date} no longer counts as missed, so your free credit was given back.`
      : `the review on ${date} no longer counts as missed, so nothing is owed for it.`);

    if (was !== 'covered') return;
    // One credit came back, so it covers one fine: the oldest still open in that quarter.
    // Not one from before the credits began: those never had a credit to use.
    const next = await models.AbsenceCharge.findOne({
      where: {
        clanId: clan.id, menteeId: person.id, kind: 'absence', status: 'open', active: true, quarter: charge.quarter,
        reason: { [Op.or]: [null, { [Op.ne]: config.EARLIER_REASON }] },
      },
      order: [['session_date', 'ASC'], ['created_at', 'ASC']], transaction,
    });
    if (!next) return;
    const saved = formatMoney(next.amountMinor, next.currency);
    await next.update({ status: 'covered', amountMinor: 0 }, { transaction });
    await this._event(ctx, { type: 'credit_moved', person, charge: next, text: `Returned credit now covers ${dayText(next.sessionDate)}, fine of ${saved} removed` });
    this._notify(ctx, person, `${clan.name}: fine of ${saved} removed`, `your returned credit now covers the review on ${dayText(next.sessionDate)}, so its fine of ${saved} was removed.`);
  }

  /**
   * Make the charges match the marks, for one review or for every due one.
   *
   * A charge is written only when ALL hold: the mark says absent (an empty mark
   * never does), no approved leave for that date, the review finished at least
   * CORRECTION_HOURS ago, it was held and finished after the clan last turned
   * this on, and the person is active in the clan. Paused people are not on Clan
   * Review, so they are not charged.
   *
   * A charge is taken back when the mark is anything else. Automatic runs wait
   * until the review is finished and settled again: starting a call clears the
   * marks, and that is not somebody saying people attended. `byHand` is a person
   * changing the mark, which takes effect at once.
   */
  async _reconcile(ctx, { sessionId = null, menteeId = null, actor = PATHMENT, byHand = false, entitled, now = new Date() }) {
    const { setting, clan, transaction } = ctx;
    const cutoff = now.getTime() - config.CORRECTION_HOURS * HOUR;
    const sessions = await models.CohortReviewSession.findAll({
      where: {
        clanId: clan.id, kind: 'review',
        ...(sessionId ? { id: sessionId } : {
          status: 'finished', finishedAt: { [Op.lte]: new Date(cutoff) }, sessionDate: { [Op.gte]: setting.startedOn },
        }),
      },
      order: [['session_date', 'ASC'], ['created_at', 'ASC']], transaction,
    });
    if (!sessions.length) return { posted: 0, reversed: 0 };

    const ids = sessions.map((s) => s.id);
    const who = menteeId ? { menteeId } : {};
    // One after another: they share the transaction's single connection.
    const entries = await models.CohortReviewEntry.findAll({
      where: { sessionId: { [Op.in]: ids }, ...who },
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName'] }],
      order: [['created_at', 'ASC']], transaction,
    });
    const charges = await models.AbsenceCharge.findAll({ where: { sessionId: { [Op.in]: ids }, kind: 'absence', active: true, ...who }, transaction });
    const leaves = await models.AbsenceLeaveRequest.findAll({
      where: { clanId: clan.id, status: 'approved', sessionDate: { [Op.in]: sessions.map((s) => String(s.sessionDate)) }, ...who }, transaction,
    });
    const members = await models.ClanMembership.findAll({
      where: { clanId: clan.id, role: 'mentee', status: 'active', ...(menteeId ? { userId: menteeId } : {}) },
      attributes: ['userId'], transaction,
    });
    const key = (a, b) => `${a}:${b}`;
    const chargeOf = new Map(charges.map((c) => [key(c.sessionId, c.menteeId), c]));
    const onLeave = new Set(leaves.map((l) => key(l.sessionDate, l.menteeId)));
    const inClan = new Set(members.map((m) => m.userId));
    const entriesOf = new Map(ids.map((id) => [id, []]));
    entries.forEach((e) => entriesOf.get(e.sessionId).push(e));

    let posted = 0;
    let reversed = 0;
    for (const session of sessions) {
      const finished = session.status === 'finished' && session.finishedAt ? new Date(session.finishedAt).getTime() : null;
      const due = finished !== null && finished <= cutoff;
      const counts = due && entitled && setting.enabled
        && String(session.sessionDate) >= String(setting.activeFromDate)
        && finished >= new Date(setting.activeSince).getTime();
      for (const entry of entriesOf.get(session.id)) {
        const absent = entry.attendance === 'absent' && !onLeave.has(key(session.sessionDate, entry.menteeId));
        const charge = chargeOf.get(key(session.id, entry.menteeId));
        if (charge && !absent && (byHand || due)) {
          await this._reverse(ctx, charge, actor, 'No longer an absence');
          reversed += 1;
        } else if (!charge && absent && counts && inClan.has(entry.menteeId)) {
          await this._post(ctx, session, { id: entry.menteeId, name: nameOf(entry.mentee) }, byHand ? actor : PATHMENT);
          posted += 1;
        }
      }
    }
    return { posted, reversed };
  }

  // ── reviews held before it was turned on ──────────────────────────────────
  /**
   * Absences since `from` that the hourly pass will never charge, because the
   * review was held or finished before the clan turned this on. Only a person
   * asking for them adds them. Already charged ones are left out, so asking
   * twice adds nothing.
   */
  async _earlier({ setting, clan, transaction }, from) {
    const finished = await models.CohortReviewSession.findAll({
      where: { clanId: clan.id, kind: 'review', status: 'finished', finishedAt: { [Op.ne]: null }, sessionDate: { [Op.gte]: from } },
      order: [['session_date', 'ASC'], ['created_at', 'ASC']], transaction,
    });
    const sessions = finished.filter((s) => String(s.sessionDate) < String(setting.activeFromDate) || new Date(s.finishedAt) < new Date(setting.activeSince));
    const ids = sessions.map((s) => s.id);
    const result = { reviews: sessions.length, unmarked: 0, items: [] };
    if (!ids.length) return result;

    const entries = await models.CohortReviewEntry.findAll({
      where: { sessionId: { [Op.in]: ids } }, attributes: ['sessionId', 'menteeId', 'attendance'],
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }], transaction,
    });
    const charges = await models.AbsenceCharge.findAll({ where: { sessionId: { [Op.in]: ids }, kind: 'absence', active: true }, attributes: ['sessionId', 'menteeId'], transaction });
    const leaves = await models.AbsenceLeaveRequest.findAll({ where: { clanId: clan.id, status: 'approved', sessionDate: { [Op.gte]: from } }, attributes: ['sessionDate', 'menteeId'], transaction });
    const members = await models.ClanMembership.findAll({ where: { clanId: clan.id, role: 'mentee', status: 'active' }, attributes: ['userId'], transaction });
    const inClan = new Set(members.map((m) => m.userId));
    const charged = new Set(charges.map((c) => `${c.sessionId}:${c.menteeId}`));
    const onLeave = new Set(leaves.map((l) => `${l.sessionDate}:${l.menteeId}`));
    const sessionOf = new Map(sessions.map((s) => [s.id, s]));
    for (const entry of entries) {
      if (!inClan.has(entry.menteeId)) continue;
      const session = sessionOf.get(entry.sessionId);
      if (!entry.attendance) result.unmarked += 1;
      if (entry.attendance !== 'absent' || charged.has(`${session.id}:${entry.menteeId}`) || onLeave.has(`${session.sessionDate}:${entry.menteeId}`)) continue;
      result.items.push({ session, person: { id: entry.menteeId, name: nameOf(entry.mentee), avatarUrl: entry.mentee?.avatarThumbUrl || null } });
    }
    result.items.sort((a, b) => String(a.session.sessionDate).localeCompare(String(b.session.sessionDate)));
    return result;
  }

  _byPerson(items) {
    const people = new Map();
    for (const { session, person } of items) {
      if (!people.has(person.id)) people.set(person.id, { person, sessions: [] });
      people.get(person.id).sessions.push(session);
    }
    return [...people.values()].sort((a, b) => b.sessions.length - a.sessions.length || a.person.name.localeCompare(b.person.name));
  }

  _assertEarlierDate(from) {
    const days = (Date.now() - new Date(`${from}T00:00:00Z`).getTime()) / (24 * HOUR);
    if (!(days >= -1 && days <= config.EARLIER_MAX_DAYS)) throw new ValidationError('Choose a date in the last 12 months');
  }

  /** What adding the earlier absences would charge. Writes nothing. */
  async previewEarlier(clanId, from) {
    this._assertEarlierDate(from);
    const setting = await models.AbsenceCreditSetting.findOne({ where: { clanId } });
    if (!setting) throw new NotFoundError('This clan does not use absence credits');
    const { reviews, unmarked, items } = await this._earlier({ setting, clan: { id: clanId } }, from);
    return {
      from, reviews, unmarked, count: items.length, fineMinor: setting.fineMinor, currency: setting.currency, totalMinor: items.length * setting.fineMinor,
      people: this._byPerson(items).map(({ person, sessions }) => ({
        menteeId: person.id, name: person.name, avatarUrl: person.avatarUrl, dates: sessions.map((s) => String(s.sessionDate)), amountMinor: sessions.length * setting.fineMinor,
      })),
    };
  }

  /**
   * Fine every earlier absence since `from`. No free credit is used: those
   * belong to the reviews after the clan turned this on. `expectedCount` and
   * `expectedMinor` are what the mentor saw, so nothing is added if a mark or
   * the fine changed in between, or if it was already added.
   */
  async addEarlier(clanId, { from, expectedCount, expectedMinor }, user) {
    this._assertEarlierDate(from);
    const actor = this.actor(user);
    const entitled = await this._entitled();
    const result = await this._withClan(clanId, async (ctx) => {
      const { setting, clan, transaction } = ctx;
      if (!entitled || !setting.enabled) throw fail('ABSENCE_CREDITS_OFF', 'Turn absence credits on for this clan first');
      const { items } = await this._earlier(ctx, from);
      const totalMinor = items.length * setting.fineMinor;
      if (items.length !== expectedCount || totalMinor !== expectedMinor) {
        throw fail('ABSENCE_CHARGES_CHANGED', 'These absences changed since you opened the list. Nothing was added. Check the list and try again.');
      }
      if (!items.length) return { added: 0 };
      // The hourly pass has to look this far back too, to take back a corrected mark.
      if (from < String(setting.startedOn)) await setting.update({ startedOn: from }, { transaction });
      const credits = `From ${dayText(setting.activeFromDate)} you have ${plural(setting.freeCredits, 'free absence')} each quarter`;
      for (const { person, sessions } of this._byPerson(items)) {
        await models.AbsenceCharge.bulkCreate(sessions.map((s) => ({
          clanId: clan.id, clanName: clan.name, menteeId: person.id, menteeName: person.name,
          sessionId: s.id, sessionDate: String(s.sessionDate), quarter: quarterOf(s.sessionDate), kind: 'absence', status: 'open', active: true,
          amountMinor: setting.fineMinor, priceMinor: setting.fineMinor, currency: setting.currency, reason: config.EARLIER_REASON,
        })), { transaction });
        const amountMinor = sessions.length * setting.fineMinor;
        const money = formatMoney(amountMinor, setting.currency);
        const missed = plural(sessions.length, 'missed review');
        await this._event(ctx, { type: 'earlier_added', person, actor, amountMinor, currency: setting.currency, text: `Fine of ${money} added for ${missed} since ${dayText(from)}` });
        const owed = await this._owed(ctx, person.id);
        this._notifyFine(ctx, person, `${clan.name}: ${money} added for ${missed}`,
          `${actor.name} added the ${clan.name} reviews you missed since ${dayText(from)}: ${sessions.map((s) => dayText(s.sessionDate)).join(', ')}. That is ${money}. In this clan you now owe ${totalsText(owed)}. ${credits}, and these did not use any. If a date looks wrong, tell your mentor.`, owed);
      }
      return { added: items.length };
    });
    if (!result) throw new NotFoundError('This clan does not use absence credits');
    return result;
  }

  async _entitled() {
    return require('./organizationService').entitlement(requireWorkspaceId(), config.FEATURE);
  }

  /** A person changed one mark (or one leave request). Never breaks the review screen: the hourly pass repeats it. */
  async markChanged(session, menteeId, user) {
    try {
      if (!session?.clanId || (session.kind && session.kind !== 'review')) return;
      if (!await models.AbsenceCreditSetting.count({ where: { clanId: session.clanId } })) return;
      const entitled = await this._entitled();
      await this._withClan(session.clanId, (ctx) => this._reconcile(ctx, {
        sessionId: session.id, menteeId, actor: this.actor(user), byHand: true, entitled,
      }));
    } catch (error) {
      console.error('[absenceCredits] could not apply a changed mark, the hourly pass will:', error.message);
    }
  }

  /** The hourly pass for the current workspace. */
  async tick(now = new Date()) {
    const settings = await models.AbsenceCreditSetting.findAll({ where: { clanId: { [Op.ne]: null } }, attributes: ['clanId', 'enabled'] });
    if (!settings.length) return { posted: 0, reversed: 0 };
    const entitled = await this._entitled();
    // Without this, a workspace that lost the extra and got it back would be
    // charged for the reviews in between.
    if (!entitled && settings.some((s) => s.enabled)) await this.disableAll();
    const total = { posted: 0, reversed: 0 };
    for (const { clanId } of settings) {
      try {
        const done = await this._withClan(clanId, (ctx) => this._reconcile(ctx, { entitled, now }));
        total.posted += done?.posted || 0;
        total.reversed += done?.reversed || 0;
      } catch (error) {
        console.error(`[absenceCredits] clan ${clanId} failed:`, error.message);
      }
    }
    return total;
  }

  async disableAll() {
    const settings = await models.AbsenceCreditSetting.findAll({ where: { enabled: true, clanId: { [Op.ne]: null } }, attributes: ['clanId'] });
    for (const { clanId } of settings) {
      await this._withClan(clanId, async (ctx) => {
        if (!ctx.setting.enabled) return;
        await ctx.setting.update({ enabled: false }, { transaction: ctx.transaction });
        await this._event(ctx, { type: 'turned_off', text: 'Turned off: the workspace no longer has absence credits. What is owed stays.' });
      });
    }
  }

  // ── the review itself changing ────────────────────────────────────────────
  /** Delete a review and take back what it charged, together or not at all. */
  async removeReview(session, user, destroy) {
    const done = await this._withClan(session.clanId, async (ctx) => {
      const charges = await models.AbsenceCharge.findAll({
        where: { sessionId: session.id, kind: 'absence', active: true }, transaction: ctx.transaction,
      });
      for (const charge of charges) this.assertNotOwn(user, charge.menteeId);
      for (const charge of charges) await this._reverse(ctx, charge, this.actor(user), 'Review deleted');
      await destroy(ctx.transaction);
      return true;
    });
    if (!done) await sequelize.transaction(destroy);
  }

  /** Move a review to another date. Charges follow it, but not into another quarter's credits. */
  async moveReview(session, date, save) {
    const done = await this._withClan(session.clanId, async (ctx) => {
      const where = { sessionId: session.id, active: true };
      const charges = await models.AbsenceCharge.findAll({ where, transaction: ctx.transaction });
      if (charges.length) {
        if (charges.some((c) => c.quarter !== quarterOf(date)) || date < String(ctx.setting.startedOn)) {
          throw fail('ABSENCE_REVIEW_CHARGED', 'This review already has absence charges, so it can only move within the same quarter. Excuse those people first to move it further.');
        }
        await models.AbsenceCharge.update({ sessionDate: date }, { where, transaction: ctx.transaction });
      }
      await save(ctx.transaction);
      return true;
    });
    if (!done) await save();
  }

  // ── money changing hands ──────────────────────────────────────────────────
  /** Nobody collects, waives, undoes or excuses their own. */
  assertNotOwn(user, menteeId) {
    if (user?.id && user.id === menteeId) throw fail('ABSENCE_OWN_RECORD', 'Someone else has to handle your own absences', 403);
  }

  /**
   * Changing attendance that was already charged moves money, so it needs the
   * same right as collecting. Core team members take attendance without it.
   */
  async assertCanChangeCharged(session, userId, menteeId = null) {
    const charged = session.clanId && await models.AbsenceCharge.count({
      where: { sessionId: session.id, kind: 'absence', active: true, ...(menteeId ? { menteeId } : {}) },
    });
    if (!charged) return;
    const authz = require('./authzService');
    const user = await models.User.findByPk(userId, { attributes: ['id', 'role'] });
    if (!await authz.can(user, PERMISSIONS.MENTEE_MANAGE, await authz.scopeOfClan(session.clanId))) {
      throw fail('ABSENCE_ALREADY_CHARGED', 'This absence already counts towards a fine. Ask the lead mentor to change it.', 403);
    }
  }

  async _openCharges(ctx, menteeId, chargeIds) {
    const ids = [...new Set(chargeIds || [])];
    if (!ids.length) throw new ValidationError('Choose at least one item');
    const charges = await models.AbsenceCharge.findAll({
      where: { id: { [Op.in]: ids }, clanId: ctx.clan.id, menteeId, status: 'open' },
      order: [['session_date', 'ASC']], transaction: ctx.transaction,
    });
    if (charges.length !== ids.length) throw fail('ABSENCE_CHARGES_CHANGED', 'Some of these were already settled or changed. Nothing was recorded. Check the list and try again.');
    // They already sent money for these. Settling or waiving them now would lose track of it.
    const sent = await models.AbsencePayment.findOne({ where: { clanId: ctx.clan.id, menteeId, status: 'waiting' }, transaction: ctx.transaction });
    const paying = new Set((sent?.items || []).map((i) => i.chargeId));
    if (charges.some((c) => paying.has(c.id))) throw fail('ABSENCE_PAYMENT_WAITING', 'They sent a payment for some of these. Confirm or reject it first.');
    return charges;
  }

  /**
   * Record money collected (or given back, when refunds outweigh fines).
   * `expectedMinor` is the total the person saw: if it is no longer right,
   * nothing is recorded. `requestKey` makes a double click one payment.
   */
  async settle({ clanId, menteeId, chargeIds, expectedMinor, method, requestKey }, user) {
    this.assertNotOwn(user, menteeId);
    if (!config.METHODS.includes(method)) throw new ValidationError('Choose how it was paid');
    if (!requestKey) throw new ValidationError('A request key is required');
    const actor = this.actor(user);
    const result = await this._withClan(clanId, async (ctx) => {
      const { transaction, clan } = ctx;
      const before = await models.AbsenceSettlement.findOne({ where: { requestKey }, transaction });
      if (before) {
        if (before.menteeId !== menteeId || before.clanId !== clanId) throw fail('ABSENCE_REQUEST_REUSED', 'This request was already used for something else');
        return before;
      }
      const charges = await this._openCharges(ctx, menteeId, chargeIds);
      const currencies = new Set(charges.map((c) => c.currency));
      if (currencies.size > 1) throw fail('ABSENCE_MIXED_CURRENCY', 'Settle one currency at a time', 400);
      const currency = [...currencies][0];
      const amountMinor = charges.reduce((sum, c) => sum + c.amountMinor, 0);
      if (amountMinor !== expectedMinor) throw fail('ABSENCE_CHARGES_CHANGED', `The total is now ${formatMoney(amountMinor, currency)}. Nothing was recorded. Check the list and try again.`);

      const person = { id: menteeId, name: charges[0].menteeName };
      const settlement = await models.AbsenceSettlement.create({
        clanId, clanName: clan.name, menteeId, menteeName: person.name, amountMinor, currency, method, requestKey, recordedBy: actor.id,
        items: charges.map((c) => ({ chargeId: c.id, sessionDate: c.sessionDate, kind: c.kind, amountMinor: c.amountMinor })),
      }, { transaction });
      await models.AbsenceCharge.update(
        { status: 'settled', settlementId: settlement.id, closedAt: new Date() },
        { where: { id: { [Op.in]: charges.map((c) => c.id) } }, transaction },
      );
      const back = amountMinor < 0;
      const money = formatMoney(Math.abs(amountMinor), currency);
      const items = plural(charges.length, 'item');
      // A refund and a fine of the same size: both are closed, no money moves.
      const even = amountMinor === 0;
      await this._event(ctx, {
        type: back ? 'refunded' : 'collected', person, actor, settlement, amountMinor, currency,
        text: even ? `Settled ${items} that cancel each other out` : `${back ? 'Gave back' : 'Collected'} ${money} (${method.replace('_', ' ')}) for ${items}`,
      });
      const owed = await this._owed(ctx, menteeId);
      const rest = Object.keys(owed).length ? `Still open in this clan: ${totalsText(owed)}.` : 'Nothing is owed in this clan now.';
      if (even) {
        this._notify(ctx, person, `${clan.name}: ${items} settled`, `${actor.name} settled ${items} that cancel each other out, so there is nothing to pay. ${rest}`);
      } else {
        this._notify(ctx, person, `${clan.name}: ${back ? 'refund' : 'payment'} of ${money} recorded`,
          `${actor.name} recorded ${money} ${back ? 'given back to you' : 'collected from you'}. ${rest} If you did not ${back ? 'receive' : 'pay'} this, tell your admin.`);
      }
      return settlement;
    });
    if (!result) throw new NotFoundError('This clan does not use absence credits');
    return result;
  }

  /**
   * A payment the mentee sent, now confirmed (absencePaymentService). The money
   * was for the fines as they stood when it was sent, so each one ends up as if
   * it had been recorded then: a fine excused while it waited becomes money to
   * give back, and one that a returned credit covered gives that credit back.
   */
  async settlePayment(ctx, payment, actor) {
    const { transaction, clan } = ctx;
    const priceOf = new Map(payment.items.map((i) => [i.chargeId, i.amountMinor]));
    const charges = await models.AbsenceCharge.findAll({ where: { id: { [Op.in]: [...priceOf.keys()] }, clanId: clan.id, menteeId: payment.menteeId }, transaction });
    if (charges.length !== priceOf.size || charges.some((c) => !['open', 'covered', 'reversed'].includes(c.status))) {
      throw fail('ABSENCE_CHARGES_CHANGED', 'These fines changed after the payment was sent, so it cannot be confirmed. Reject it, then record the money by hand.');
    }
    const { currency, amountMinor } = payment;
    const person = { id: payment.menteeId, name: payment.menteeName };
    const money = formatMoney(amountMinor, currency);
    const settlement = await models.AbsenceSettlement.create({
      clanId: clan.id, clanName: clan.name, menteeId: person.id, menteeName: person.name, amountMinor, currency,
      method: 'bank_transfer', requestKey: `payment:${payment.id}`, recordedBy: actor.id, items: payment.items,
    }, { transaction });
    const excused = charges.filter((c) => c.status === 'reversed');
    for (const charge of charges) {
      await charge.update({ status: 'settled', amountMinor: priceOf.get(charge.id), settlementId: settlement.id, closedAt: new Date() }, { transaction });
    }
    await this._event(ctx, { type: 'collected', person, actor, settlement, amountMinor, currency, text: `Confirmed ${money} for ${plural(charges.length, 'fine')}, transaction ${payment.reference}` });
    const confirmed = ctx.eventId;
    for (const charge of excused) await this._reverse(ctx, charge, actor, 'Excused before the payment was confirmed');
    ctx.eventId = confirmed;
    const owed = await this._owed(ctx, person.id);
    const rest = Object.keys(owed).length ? `Still open in this clan: ${totalsText(owed)}.` : 'Nothing is owed in this clan now.';
    this._notify(ctx, person, `${clan.name}: payment of ${money} confirmed`, `${actor.name} confirmed your payment of ${money} (transaction ${payment.reference}). ${rest}`);
    return settlement;
  }

  async waive({ clanId, menteeId, chargeIds, reason }, user) {
    this.assertNotOwn(user, menteeId);
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw new ValidationError('Give a reason. The mentee will see it.');
    const actor = this.actor(user);
    const result = await this._withClan(clanId, async (ctx) => {
      const charges = await this._openCharges(ctx, menteeId, chargeIds);
      if (charges.some((c) => c.kind !== 'absence')) throw fail('ABSENCE_REFUND_NOT_WAIVABLE', 'A refund is owed to the mentee, so it cannot be waived', 400);
      await models.AbsenceCharge.update(
        { status: 'waived', reason: why, closedAt: new Date() },
        { where: { id: { [Op.in]: charges.map((c) => c.id) } }, transaction: ctx.transaction },
      );
      const person = { id: menteeId, name: charges[0].menteeName };
      const totals = totalsOf(charges);
      for (const currency of Object.keys(totals)) {
        await this._event(ctx, { type: 'waived', person, actor, amountMinor: totals[currency], currency, text: `Waived ${formatMoney(totals[currency], currency)}: ${why}` });
      }
      this._notify(ctx, person, `${ctx.clan.name}: ${totalsText(totals)} waived`, `${actor.name} waived ${totalsText(totals)}, so you no longer owe it. Reason: ${why}`);
      return { waived: charges.length };
    });
    if (!result) throw new NotFoundError('This clan does not use absence credits');
    return result;
  }

  /** Take back a payment recorded by mistake: what it settled is open again. */
  async undoSettlement({ settlementId, clanId, menteeId }, user) {
    // Named by all three, so an id from another clan finds nothing.
    const found = await models.AbsenceSettlement.findOne({ where: { id: settlementId, clanId, menteeId } });
    if (!found) throw new NotFoundError('Payment not found');
    this.assertNotOwn(user, found.menteeId);
    const actor = this.actor(user);
    // The day it was recorded where the clan is, not in UTC: the two differ every evening or morning.
    const zone = await require('./absenceCreditSettingsService').timezoneOf(await models.Clan.findByPk(clanId));
    const on = dayText(todayInZone(zone, found.createdAt));
    return this._withClan(found.clanId, async (ctx) => {
      const { transaction, clan } = ctx;
      const settlement = await models.AbsenceSettlement.findByPk(settlementId, { transaction });
      if (settlement.undoneAt) return settlement;
      const charges = await models.AbsenceCharge.findAll({ where: { settlementId }, transaction });
      const refunds = await models.AbsenceCharge.findAll({
        where: { refundOfId: { [Op.in]: charges.map((c) => c.id) }, status: { [Op.in]: ['open', 'settled'] } }, transaction,
      });
      if (refunds.some((r) => r.status === 'settled')) throw fail('ABSENCE_ALREADY_REFUNDED', 'Part of this payment was already given back. Undo that refund first.');
      const refundOf = new Map(refunds.map((r) => [r.refundOfId, r]));
      for (const charge of charges) {
        const refund = refundOf.get(charge.id);
        if (refund) {
          // Never paid after all and not an absence either: neither side owes anything.
          await refund.update({ status: 'reversed', active: false, reason: 'Payment undone', closedAt: new Date() }, { transaction });
          await charge.update({ status: 'reversed', active: false, settlementId: null, reason: 'No longer an absence' }, { transaction });
        } else {
          await charge.update({ status: 'open', settlementId: null, closedAt: null }, { transaction });
        }
      }
      await settlement.update({ undoneAt: new Date(), undoneBy: actor.id }, { transaction });
      // Its transaction ID can be sent again.
      await models.AbsencePayment.update({ status: 'undone' }, { where: { settlementId, status: 'confirmed' }, transaction });

      const person = { id: settlement.menteeId, name: settlement.menteeName };
      const back = settlement.amountMinor < 0;
      const money = formatMoney(Math.abs(settlement.amountMinor), settlement.currency);
      const what = settlement.amountMinor === 0 ? 'settlement with no money' : `${back ? 'refund' : 'payment'} of ${money}`;
      await this._event(ctx, { type: 'payment_undone', person, actor, settlement, amountMinor: -settlement.amountMinor, currency: settlement.currency, text: `Undid the ${what} from ${on}` });
      this._notify(ctx, person, `${clan.name}: ${what} undone`, `${actor.name} removed the ${what} recorded on ${on}. Open in this clan now: ${totalsText(await this._owed(ctx, person.id))}.`);
      return settlement;
    });
  }
}

module.exports = new AbsenceCreditLedgerService();
module.exports.helpers = { fail, nameOf, plural, dayText, totalsOf, totalsText };
