const Joi = require('joi');

/**
 * The daily log routes, as this server accepts and answers them.
 *
 * Checked against what the mobile app sends and reads (contracts/
 * mobile-api-routes.json) by `npm run contract:mobile`, and against the real
 * responses by tests/contracts/mobile-schemas.test.js. The first keeps the two
 * apps agreeing; the second keeps this file honest about the server.
 */

const uuid = Joi.string().uuid();
const dateKey = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

/** A DailyLogEntry row as JSON. Other columns ride along and are allowed. */
const entry = Joi.object({
  id: uuid.required(),
  dateKey: dateKey.required(),
  tasksDone: Joi.array().items(uuid).required(),
  slotsDone: Joi.array().items(Joi.string().max(64)).required(),
  note: Joi.string().allow('', null).required(),
  loggedAt: Joi.string().isoDate().required(),
}).unknown(true);

const streak = Joi.object({
  current: Joi.number().integer().min(0).required(),
  longest: Joi.number().integer().min(0).required(),
});

module.exports = {
  'GET /mentee/daily-log': {
    response: Joi.object({
      entries: Joi.array().items(entry).required(),
      streak: streak.required(),
    }),
  },
  'POST /mentee/daily-log': {
    // `dateKey` is still accepted and ignored: the server decides the day
    // (dailyLogService.upsert), and older clients still send one.
    request: Joi.object({
      tasksDone: Joi.array().items(uuid),
      slotsDone: Joi.array().items(Joi.string().max(64)),
      note: Joi.string().allow('', null),
      dateKey,
    }),
    response: Joi.object({
      entry: entry.required(),
      streak: streak.required(),
    }),
  },
};
