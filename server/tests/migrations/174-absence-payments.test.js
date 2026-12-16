'use strict';

/** Migration 174: apply, re-run and rollback, and its table matches the model. */

const { sequelize, models } = require('../../src/db');
const { cleanDb } = require('../helpers/seed');
const migration = require('../../scripts/migrations/174_absence_payments');

const db = sequelize;
const columns = async (table) => Object.keys(await sequelize.getQueryInterface().describeTable(table)).sort();
const fields = (model) => Object.values(model.rawAttributes).map((a) => a.field).sort();

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await cleanDb();
  await migration.up({ db });
});
// Later suites use the same database: leave it migrated.
afterAll(() => migration.up({ db }));

it('keeps a clan’s settings, matches the models, and is a no-op the second time', async () => {
  await migration.down({ db });
  expect(await columns('absence_credit_settings')).not.toContain('payment_accounts');
  const [[{ id }]] = await db.query('SELECT id FROM organizations LIMIT 1');
  await db.query(`INSERT INTO absence_credit_settings (id, organization_id, fine_minor, currency, started_on, active_since, active_from_date) VALUES (gen_random_uuid(), '${id}', 500, 'PKR', '2026-10-05', NOW(), '2026-10-05')`);
  await migration.up({ db });
  await migration.up({ db });
  expect(await columns('absence_payments')).toEqual(fields(models.AbsencePayment));
  expect(await columns('absence_credit_settings')).toEqual(fields(models.AbsenceCreditSetting));
  expect(await models.AbsenceCreditSetting.findOne()).toMatchObject({ fineMinor: 500, paymentAccounts: [], paymentNote: null });
});

it('lets one live payment use a transaction ID, and refuses to roll back over money unless forced', async () => {
  const sent = { clanName: 'Harbor', menteeName: 'M', amountMinor: 500, currency: 'PKR', reference: 'AB1234', referenceKey: 'AB1234', proofHash: 'x', requestKey: 'one-request' };
  const first = await models.AbsencePayment.create(sent);
  await expect(models.AbsencePayment.create({ ...sent, requestKey: 'two-request' })).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError' });
  await first.update({ status: 'rejected' });
  await models.AbsencePayment.create({ ...sent, requestKey: 'two-request' });
  await expect(migration.down({ db })).rejects.toThrow(/record\(s\) of people's money/);
  await migration.down({ db, force: true });
  expect(await columns('absence_credit_settings')).not.toContain('payment_note');
});
