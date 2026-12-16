'use strict';

/** Migration 173: apply, re-run and rollback, and its tables match the models. */

const { sequelize, models } = require('../../src/db');
const { cleanDb, createAdmin } = require('../helpers/seed');
const created = require('../../scripts/migrations/173_absence_credits');
const payments = require('../../scripts/migrations/174_absence_payments');

const NAMES = ['AbsenceCreditSetting', 'AbsenceCharge', 'AbsenceSettlement', 'AbsencePayment', 'AbsenceEvent', 'AbsenceLeaveRequest', 'AbsenceCreditLimit', 'AbsenceCreditRequest'];
const db = sequelize;
// 174 adds to one of these tables and one beside them, so they go up and down together.
const migration = {
  up: async (o) => { await created.up(o); await payments.up(o); },
  down: async (o) => { await created.down(o); await payments.down(o); },
};
const tables = async () => (await sequelize.getQueryInterface().showAllTables()).filter((t) => t.startsWith('absence_')).sort();

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await cleanDb();
  await migration.up({ db });
});
// Later suites use the same database: leave it migrated.
afterAll(() => migration.up({ db }));

it('creates every table with the columns the models read, and is a no-op the second time', async () => {
  await migration.down({ db });
  expect(await tables()).toEqual([]);
  await migration.up({ db });
  await migration.up({ db });
  expect(await tables()).toEqual(NAMES.map((n) => models[n].getTableName()).sort());
  for (const name of NAMES) {
    const columns = Object.keys(await sequelize.getQueryInterface().describeTable(models[name].getTableName())).sort();
    expect(columns).toEqual(Object.values(models[name].rawAttributes).map((a) => a.field).sort());
  }
});

it('adds the plan key as off, keeps a value that is already there, and rollback removes it', async () => {
  const plan = await models.Plan.findOne();
  await plan.update({ features: { ...plan.features, absenceCredits: true } });
  await migration.up({ db });
  expect((await plan.reload()).features.absenceCredits).toBe(true);
  await migration.down({ db });
  expect((await plan.reload()).features).not.toHaveProperty('absenceCredits');
  await migration.up({ db });
  expect((await plan.reload()).features.absenceCredits).toBe(false);
});

it('refuses to roll back over money unless forced', async () => {
  const admin = await createAdmin();
  const charge = { clanName: 'Harbor', menteeId: admin.id, menteeName: 'M', sessionDate: '2026-10-10', quarter: '2026-Q4', kind: 'absence', status: 'open', amountMinor: 500, priceMinor: 500, currency: 'PKR' };
  await models.AbsenceCharge.create(charge);
  await expect(models.AbsenceCharge.create({ ...charge, amountMinor: -500 })).rejects.toThrow();
  await expect(migration.down({ db })).rejects.toThrow(/record\(s\) of people's money/);
  await migration.down({ db, force: true });
  expect(await tables()).toEqual([]);
});
