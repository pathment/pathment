const { createHash, randomUUID } = require('crypto');
const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { uploadToCloudinary, deleteFromCloudinary, privateImageUrl } = require('../utils/cloudinaryUpload');
const { readImageInfo } = require('../utils/imageInfo');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { PERMISSIONS } = require('../config/permissions');
const config = require('../config/absenceCredits');
const authz = require('./authzService');
const ledger = require('./absenceCreditLedgerService');

const { fail, nameOf, plural } = ledger.helpers;
const { formatMoney } = config;
const FOLDER = 'pathment/absence-payments';
const RECENT = 50;
const LIVE = { status: { [Op.in]: ['waiting', 'confirmed'] } };

/** 'ft-2410 99' and 'FT241099' are the same transfer. */
const referenceKey = (text) => String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const ending = (number) => number.replace(/[^A-Za-z0-9]/g, '').slice(-4);
const accountText = (a) => `${a.label} ending ${ending(a.accountNumber)}`;

/**
 * A mentee pays outside Pathment, then sends the transaction ID and a
 * screenshot. That changes nothing about what they owe: the fines stay open
 * until somebody who handles the clan's money says it arrived, and the ledger
 * then records it like any other payment.
 *
 * The screenshot is of somebody's bank app, so it is stored as a private file
 * and only reached through a link that expires.
 */
class AbsencePaymentService {
  // ── where to send the money ───────────────────────────────────────────────
  detailsJson(setting) {
    return {
      accounts: (setting.paymentAccounts || []).map(({ id, label, accountName, accountNumber }) => ({ id, label, accountName, accountNumber })),
      note: setting.paymentNote || '',
    };
  }

  async saveDetails(clanId, { accounts, note }, user) {
    const actor = ledger.actor(user);
    const handlers = await this._handlers(clanId);
    const done = await ledger._withClan(clanId, async (ctx) => {
      const { setting, clan, transaction } = ctx;
      const before = this.detailsJson(setting);
      const known = new Set(before.accounts.map((a) => a.id));
      const next = accounts.map(({ id, label, accountName, accountNumber }) => ({ id: known.has(id) ? id : randomUUID(), label, accountName, accountNumber }));
      if (JSON.stringify({ accounts: next, note: note || '' }) === JSON.stringify(before)) return setting;
      await setting.update({ paymentAccounts: next, paymentNote: note || null, updatedBy: user.id }, { transaction });
      const list = next.map(accountText).join(', ');
      await ledger._event(ctx, { type: 'payment_details_changed', actor, text: next.length ? `Payment details changed: ${list}` : 'Payment details removed' });
      // Where money goes is worth a second pair of eyes, so the others who handle it are told.
      this._tellHandlers(ctx, handlers, user, {
        title: `${clan.name}: payment details changed`,
        message: `${actor.name} changed where mentees send their absence fines. ${next.length ? `Now: ${list}.` : 'There are none now.'} If you did not expect this, check it.`,
      });
      return setting;
    });
    if (!done) throw new NotFoundError('Turn absence credits on for this clan first');
    return done;
  }

  /** The clan's mentors who may handle its money, however they got the role (see `authz.mentoredClanIds`). */
  async _handlers(clanId) {
    const [clan, rows, grants, cover, scope] = await Promise.all([
      models.Clan.findByPk(clanId, { attributes: ['id', 'leadMentorId'] }),
      models.ClanMembership.findAll({ where: { clanId, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: 'active' }, attributes: ['userId'] }),
      models.RoleAssignment.findAll({ where: { scopeType: 'clan', scopeId: clanId, role: { [Op.in]: ['lead_mentor', 'co_mentor'] } }, attributes: ['userId'] }),
      models.CrossClanAssignment.findAll({ where: { toClanId: clanId, status: 'active' }, attributes: ['userId'] }),
      authz.scopeOfClan(clanId),
    ]);
    const ids = [...new Set([clan?.leadMentorId, ...[...rows, ...grants, ...cover].map((r) => r.userId)].filter(Boolean))];
    const users = await models.User.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'role'] });
    const allowed = [];
    for (const user of users) if (await authz.can(user, PERMISSIONS.MENTEE_MANAGE, scope)) allowed.push(user.id);
    return allowed;
  }

  _tellHandlers(ctx, handlers, except, { title, message }) {
    for (const userId of handlers) {
      if (userId === except.id) continue;
      ctx.notices.push({
        userId, title, message, clanId: ctx.clan.id, eventId: ctx.eventId,
        eventKey: NOTIFICATION_EVENTS.ABSENCE_PAYMENT_SENT, actionUrl: `/mentor/review?clan=${ctx.clan.id}`, actionLabel: 'Open Clan Review',
      });
    }
  }

  // ── reading ───────────────────────────────────────────────────────────────
  json(row) {
    return {
      id: row.id, clanId: row.clanId, menteeId: row.menteeId, menteeName: row.menteeName, menteeAvatarUrl: row.mentee?.avatarThumbUrl || null,
      amountMinor: row.amountMinor, currency: row.currency, items: row.items, paidTo: row.paidTo, reference: row.reference,
      status: row.status, reason: row.reason, settlementId: row.settlementId, createdAt: row.createdAt, decidedAt: row.decidedAt,
    };
  }

  async waiting(clanId) {
    const rows = await models.AbsencePayment.findAll({
      where: { clanId, status: 'waiting' }, order: [['created_at', 'ASC']],
      include: [{ model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }],
    });
    return rows.map((r) => this.json(r));
  }

  async ofPerson(clanId, menteeId) {
    const rows = await models.AbsencePayment.findAll({ where: { clanId, menteeId, status: { [Op.ne]: 'withdrawn' } }, order: [['created_at', 'DESC']], limit: RECENT });
    return rows.map((r) => this.json(r));
  }

  /** `where` says who is asking: the mentee's own, or one clan's. */
  async proofUrl(where) {
    const row = await models.AbsencePayment.findOne({ where });
    if (!row?.proofPublicId) throw new NotFoundError('Screenshot not found');
    return { url: privateImageUrl(row.proofPublicId, row.proofFormat, config.PROOF_LINK_SECONDS) };
  }

  // ── the mentee ────────────────────────────────────────────────────────────
  _proofFormat(file) {
    const info = file && readImageInfo(file.buffer);
    if (!info) throw new ValidationError(config.PROOF_MESSAGES.type);
    if (file.buffer.length > config.PROOF_MAX_BYTES) throw new ValidationError(config.PROOF_MESSAGES.size);
    return info.type === 'png' ? 'png' : 'jpg';
  }

  async send(user, { clanId, chargeIds, expectedMinor, reference, accountId, requestKey }, file) {
    const format = this._proofFormat(file);
    const key = referenceKey(reference);
    if (key.length < 4) throw new ValidationError('Enter the transaction ID from your payment');
    const sentBefore = () => models.AbsencePayment.findOne({ where: { requestKey, menteeId: user.id } });
    const repeat = await sentBefore();
    if (repeat) return this.json(repeat);
    if (!await models.AbsenceCreditSetting.count({ where: { clanId } })) throw new NotFoundError('This clan does not use absence credits');

    // Checked before the file is stored, and again under the clan's lock before anything is written.
    const draft = { clanId, menteeId: user.id, chargeIds, expectedMinor, key, hash: createHash('sha256').update(file.buffer).digest('hex') };
    await this._check(draft);
    const handlers = await this._handlers(clanId);

    let publicId = null;
    try {
      publicId = (await uploadToCloudinary(file.buffer, FOLDER, 'image', { type: 'authenticated', use_filename: false })).public_id;
    } catch (error) {
      console.error('[absenceCredits] screenshot upload failed:', error.message);
    }
    if (!publicId) throw new ValidationError(config.PROOF_MESSAGES.failed);

    try {
      const row = await ledger._withClan(clanId, async (ctx) => {
        const { transaction, clan, setting } = ctx;
        const { charges, currency } = await this._check(draft, transaction);
        const account = (setting.paymentAccounts || []).find((a) => a.id === accountId);
        const payment = await models.AbsencePayment.create({
          clanId, clanName: clan.name, menteeId: user.id, menteeName: charges[0].menteeName, amountMinor: expectedMinor, currency,
          items: charges.map((c) => ({ chargeId: c.id, sessionDate: c.sessionDate, kind: c.kind, amountMinor: c.amountMinor })),
          paidTo: account ? accountText(account) : null, reference: String(reference).trim(), referenceKey: key,
          proofPublicId: publicId, proofFormat: format, proofHash: draft.hash, requestKey,
        }, { transaction });
        const money = formatMoney(expectedMinor, currency);
        const fines = plural(charges.length, 'fine');
        await ledger._event(ctx, {
          type: 'payment_sent', person: { id: user.id, name: payment.menteeName }, actor: ledger.actor(user), amountMinor: expectedMinor, currency,
          text: `Sent a payment of ${money} for ${fines} to be confirmed, transaction ${payment.reference}`,
        });
        this._tellHandlers(ctx, handlers, user, {
          title: `${payment.menteeName} sent a payment of ${money}`,
          message: `It is for ${fines} in ${clan.name}${payment.paidTo ? `, paid to ${payment.paidTo}` : ''}. Transaction ID: ${payment.reference}. Check that the money arrived, then confirm it under Absence credits, Payments.`,
        });
        return payment;
      });
      return this.json(row);
    } catch (error) {
      this._discard(publicId);
      if (error.name !== 'SequelizeUniqueConstraintError') throw error;
      // The same press twice, or the same transfer sent in two clans at once.
      const same = await sentBefore();
      if (same) return this.json(same);
      throw this._referenceUsed();
    }
  }

  _referenceUsed() {
    return fail('ABSENCE_REFERENCE_USED', 'This transaction ID was already sent. Check the number, or message your mentor if it is right.');
  }

  /** Refuses anything a mentor could not confirm later. Returns the fines it would pay. */
  async _check({ clanId, menteeId, chargeIds, expectedMinor, key, hash }, transaction) {
    const exists = (where) => models.AbsencePayment.count({ where, transaction });
    if (await exists({ clanId, menteeId, status: 'waiting' })) {
      throw fail('ABSENCE_PAYMENT_WAITING', 'You already sent a payment that is waiting to be confirmed. Withdraw it first if it was wrong.');
    }
    if (await exists({ referenceKey: key, ...LIVE })) throw this._referenceUsed();
    if (await exists({ proofHash: hash, ...LIVE })) {
      throw fail('ABSENCE_PROOF_USED', 'This screenshot was already sent for another payment. Attach the one for this payment.');
    }
    const ids = [...new Set(chargeIds)];
    const charges = await models.AbsenceCharge.findAll({
      where: { id: { [Op.in]: ids }, clanId, menteeId, status: 'open', kind: 'absence' }, order: [['session_date', 'ASC']], transaction,
    });
    if (!charges.length || charges.length !== ids.length) throw fail('ABSENCE_CHARGES_CHANGED', 'Your fines changed since you opened this page. Nothing was sent. Check the list and try again.');
    const { currency } = charges[0];
    if (charges.some((c) => c.currency !== currency)) throw fail('ABSENCE_MIXED_CURRENCY', 'Pay one currency at a time', 400);
    const total = charges.reduce((sum, c) => sum + c.amountMinor, 0);
    if (total !== expectedMinor) throw fail('ABSENCE_CHARGES_CHANGED', `The total is now ${formatMoney(total, currency)}. Nothing was sent. Check the list and try again.`);
    return { charges, currency };
  }

  async withdraw(user, id) {
    const own = await models.AbsencePayment.findOne({ where: { id, menteeId: user.id } });
    if (!own) throw new NotFoundError('Payment not found');
    const done = await ledger._withClan(own.clanId, async (ctx) => {
      const row = await this._waitingRow(ctx, id);
      await row.update({ status: 'withdrawn', decidedAt: new Date(), proofPublicId: null }, { transaction: ctx.transaction });
      await ledger._event(ctx, {
        type: 'payment_withdrawn', person: { id: user.id, name: row.menteeName }, actor: ledger.actor(user), amountMinor: row.amountMinor, currency: row.currency,
        text: `Withdrew the payment of ${formatMoney(row.amountMinor, row.currency)} before it was confirmed`,
      });
      return true;
    });
    // The clan was deleted: keep the screenshot, it is the only proof left.
    if (!done) throw new NotFoundError('Payment not found');
    this._discard(own.proofPublicId);
    return { withdrawn: true };
  }

  // ── whoever handles the money ─────────────────────────────────────────────
  /** Read again under the clan's lock, so it is answered once. */
  async _waitingRow(ctx, id) {
    const row = await models.AbsencePayment.findByPk(id, { transaction: ctx.transaction });
    if (row.status !== 'waiting') throw fail('ABSENCE_PAYMENT_DECIDED', 'This payment was already answered or withdrawn');
    return row;
  }

  /** The payment, when it belongs to this clan (and person) and is not the caller's own. */
  async _find({ clanId, menteeId, paymentId }, user) {
    const row = await models.AbsencePayment.findOne({ where: { id: paymentId, clanId, ...(menteeId ? { menteeId } : {}) } });
    if (!row) throw new NotFoundError('Payment not found');
    ledger.assertNotOwn(user, row.menteeId);
    return row;
  }

  async confirm(where, user) {
    const { id, clanId } = await this._find(where, user);
    const done = await ledger._withClan(clanId, async (ctx) => {
      const current = await models.AbsencePayment.findByPk(id, { transaction: ctx.transaction });
      // Pressed twice, or by two mentors: recorded once, and both see it confirmed.
      if (current.status === 'confirmed') return current;
      const payment = await this._waitingRow(ctx, id);
      const settlement = await ledger.settlePayment(ctx, payment, ledger.actor(user));
      return payment.update({ status: 'confirmed', settlementId: settlement.id, decidedBy: user.id, decidedAt: new Date() }, { transaction: ctx.transaction });
    });
    return this.json(done);
  }

  async reject(where, reason, user) {
    const { id, clanId } = await this._find(where, user);
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw new ValidationError('Say what is wrong. The mentee will see it.');
    const actor = ledger.actor(user);
    const done = await ledger._withClan(clanId, async (ctx) => {
      const payment = await this._waitingRow(ctx, id);
      await payment.update({ status: 'rejected', reason: why, decidedBy: user.id, decidedAt: new Date() }, { transaction: ctx.transaction });
      const person = { id: payment.menteeId, name: payment.menteeName };
      const money = formatMoney(payment.amountMinor, payment.currency);
      await ledger._event(ctx, { type: 'payment_rejected', person, actor, amountMinor: payment.amountMinor, currency: payment.currency, text: `Did not confirm the payment of ${money}: ${why}` });
      ledger._notify(ctx, person, `${ctx.clan.name}: payment of ${money} not confirmed`, `${actor.name} could not confirm your payment of ${money} (transaction ${payment.reference}). Reason: ${why}. The fines are still open, so please check it and send it again.`);
      return payment;
    });
    return this.json(done);
  }

  /** Best effort: a file left in storage must never fail the request. */
  _discard(publicId) {
    if (!publicId) return;
    Promise.resolve(deleteFromCloudinary(publicId, 'image', { type: 'authenticated' }))
      .catch((error) => console.error('[absenceCredits] could not delete a screenshot:', error.message));
  }
}

module.exports = new AbsencePaymentService();
