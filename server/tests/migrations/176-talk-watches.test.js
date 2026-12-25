'use strict';

/** Migration 176: apply, re-run and rollback, and its table matches the model. */

const { sequelize: db, models } = require('../../src/db');
const migration = require('../../scripts/migrations/176_talk_watches');

beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
// Later suites use the same database: leave it migrated.
afterAll(() => migration.up({ db }));

it('matches the model, is a no-op the second time, and rolls back when empty', async () => {
  await migration.down({ db, force: true });
  await migration.up({ db });
  await migration.up({ db });
  const columns = Object.keys(await db.getQueryInterface().describeTable('talk_watches')).sort();
  expect(columns).toEqual(Object.values(models.TalkWatch.rawAttributes).map((a) => a.field).sort());
  await migration.down({ db });
  const [[{ present }]] = await db.query("SELECT to_regclass('talk_watches') IS NOT NULL AS present");
  expect(present).toBe(false);
});
