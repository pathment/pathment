const Joi = require('joi');
const { CURRENCIES, METHODS, MAX_FREE_CREDITS, HARD_MAX_MINOR, MAX_PAYMENT_ACCOUNTS } = require('../config/absenceCredits');

const id = Joi.string().uuid();
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);
const minor = Joi.number().integer().strict();

/** Amounts are whole minor units. `strict` refuses "500" and 500.5 rather than guessing. */
module.exports = {
  clan: Joi.object({ clanId: id }),
  menteeParams: Joi.object({ menteeId: id.required() }),
  idParams: Joi.object({ id: id.required() }),
  clanPersonParams: Joi.object({ clanId: id.required(), menteeId: id.required() }),
  undoParams: Joi.object({ clanId: id.required(), menteeId: id.required(), settlementId: id.required() }),
  settings: Joi.object({
    clanId: id,
    fineMinor: minor.min(1).max(HARD_MAX_MINOR).required(),
    currency: Joi.string().valid(...Object.keys(CURRENCIES)).required(),
    freeCredits: Joi.number().integer().min(0).max(MAX_FREE_CREDITS).required(),
  }),
  earlier: Joi.object({ clanId: id, from: date.required() }),
  addEarlier: Joi.object({ clanId: id, from: date.required(), expectedCount: Joi.number().integer().min(1).required(), expectedMinor: minor.required() }),
  settle: Joi.object({
    clanId: id,
    chargeIds: Joi.array().items(id).min(1).max(500).required(),
    expectedMinor: minor.required(),
    method: Joi.string().valid(...METHODS).required(),
    requestKey: Joi.string().trim().min(8).max(64).required(),
  }),
  waive: Joi.object({
    clanId: id,
    chargeIds: Joi.array().items(id).min(1).max(500).required(),
    reason: Joi.string().trim().min(1).max(300).required(),
  }),
  paymentDetails: Joi.object({
    clanId: id,
    accounts: Joi.array().max(MAX_PAYMENT_ACCOUNTS).required().items(Joi.object({
      id: id.allow('', null),
      label: Joi.string().trim().min(1).max(40).required(),
      accountName: Joi.string().trim().min(1).max(80).required(),
      accountNumber: Joi.string().trim().min(4).max(40).pattern(/^[A-Za-z0-9+ -]+$/).required()
        .messages({ 'string.pattern.base': 'An account number can only have letters, numbers, spaces, dashes and +' }),
    })),
    note: Joi.string().trim().max(300).allow('').default(''),
  }),
  // Sent as a form because of the screenshot, so the numbers arrive as text.
  payment: Joi.object({
    clanId: id.required(),
    chargeIds: Joi.array().items(id).single().min(1).max(500).required(),
    expectedMinor: Joi.number().integer().min(1).required(),
    reference: Joi.string().trim().min(4).max(60).required(),
    accountId: id.allow('', null),
    requestKey: Joi.string().trim().min(8).max(64).required(),
  }),
  rejectPayment: Joi.object({ clanId: id, reason: Joi.string().trim().min(1).max(300).required() }),
  adminPaymentParams: Joi.object({ clanId: id.required(), menteeId: id.required(), paymentId: id.required() }),
  decideLeave: Joi.object({ clanId: id, approved: Joi.boolean().required() }),
  leave: Joi.object({ clanId: id.required(), sessionDate: date.required(), reason: Joi.string().trim().min(1).max(500).required() }),
  limits: Joi.object({ limits: Joi.object().pattern(Joi.string().valid(...Object.keys(CURRENCIES)), minor.min(1).max(HARD_MAX_MINOR)).min(1).required() }),
  period: Joi.object({ from: date.allow(''), to: date.allow('') }),
  activity: Joi.object({ before: Joi.date().iso() }),
};
