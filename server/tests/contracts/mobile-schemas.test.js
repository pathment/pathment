'use strict';

/**
 * The server's mobile schemas, held to what the server really does.
 *
 * `npm run contract:mobile` checks the app against src/contracts/mobile, with
 * no database. That only helps if those schemas describe the server truthfully,
 * so each route is called here for real and its answer validated against them.
 * A schema that claims a field the server stopped sending fails here, before it
 * can tell the contract check something false.
 *
 * Every route in src/contracts/mobile needs a case below; the last test fails
 * when one is added without one.
 */

const request = require('supertest');
const { randomUUID } = require('crypto');
const app = require('../../src/index');
const { models } = require('../../src/db');
const schemas = require('../../src/contracts/mobile');
const { cleanDb, createMentee, authHeader } = require('../helpers/seed');

/** Validate exactly as the JSON arrived: no type coercion, unknown fields allowed where the schema says so. */
function expectFits(schema, value) {
  const { error } = schema.validate(value, { abortEarly: false, convert: false });
  expect(error ? error.details.map((d) => d.message) : []).toEqual([]);
}

let mentee;
const as = () => ({ Authorization: authHeader(mentee) });

beforeEach(async () => {
  await cleanDb();
  mentee = await createMentee();
  await models.MenteeProfile.findOrCreate({ where: { userId: mentee.id } });
  await models.UserSettings.findOrCreate({
    where: { userId: mentee.id },
    defaults: { userId: mentee.id, timezone: 'UTC' },
  });
});

const cases = {
  'POST /mentee/daily-log': async () => {
    const body = { tasksDone: [randomUUID()], slotsDone: ['focused-build-time'], note: 'Shipped the retry path' };
    expectFits(schemas['POST /mentee/daily-log'].request, body);

    const res = await request(app).post('/api/mentee/daily-log').set(as()).send(body);
    expect(res.status).toBe(200);
    expectFits(schemas['POST /mentee/daily-log'].response, res.body.data);
    expect(res.body.data.entry.tasksDone).toEqual(body.tasksDone);
  },

  'GET /mentee/daily-log': async () => {
    await request(app).post('/api/mentee/daily-log').set(as()).send({ tasksDone: [], slotsDone: [] });
    const res = await request(app).get('/api/mentee/daily-log?limit=14').set(as());
    expect(res.status).toBe(200);
    expect(res.body.data.entries).toHaveLength(1);
    expectFits(schemas['GET /mentee/daily-log'].response, res.body.data);
  },
};

describe('real responses fit the server mobile schemas', () => {
  for (const [key, run] of Object.entries(cases)) it(key, run);

  it('has a case for every route in src/contracts/mobile', () => {
    expect(Object.keys(cases).sort()).toEqual(Object.keys(schemas).sort());
  });
});
