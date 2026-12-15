'use strict';

/**
 * The parts of the program picture that only show against the real models:
 * the column exists and is empty by default, the real workspace filter is on
 * the query that finds the program, and migration 172 says what the model says.
 * Nothing connects: the SQL is captured on its way out.
 */

const { sequelize, models } = require('../../src/db');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const pictures = require('../../src/services/programPictureService');
const migrationDb = require('../../scripts/migrations/_db');
const migration = require('../../scripts/migrations/172_program_picture');

const PROGRAM = '11111111-1111-4111-8111-111111111111';
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

afterEach(() => jest.restoreAllMocks());

test('there is no picture by default', () => {
  expect(models.Program.rawAttributes.pictureUrl).toMatchObject({ field: 'picture_url', allowNull: true });
  expect(models.Program.build({ name: 'x' }).pictureUrl ?? null).toBeNull();
});

test('looking up the program carries the workspace filter', async () => {
  const sql = [];
  jest.spyOn(sequelize, 'query').mockImplementation(async (q) => { sql.push(typeof q === 'string' ? q : q.query); return null; });
  await runWithRequestContext({ organizationId: ORG_A }, async () => {
    await expect(pictures.setPicture(PROGRAM, { id: 'u' }, null)).rejects.toMatchObject({ statusCode: 404 });
  });
  expect(sql).toHaveLength(1);
  expect(sql[0]).toContain(`"organization_id" = '${ORG_A}'`);
  expect(sql[0]).toContain('"deleted_at" IS NULL');
});

describe('migration 172', () => {
  let ran;
  beforeEach(() => {
    ran = [];
    jest.spyOn(migrationDb, 'query').mockImplementation(async (q) => { ran.push(q); return [[]]; });
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  test('adds one nullable column and can be run again', async () => {
    await migration.up();
    expect(ran).toEqual(['ALTER TABLE programs ADD COLUMN IF NOT EXISTS picture_url TEXT']);
  });
  test('a dry run writes nothing', async () => {
    await migration.up({ dryRun: true });
    expect(ran).toEqual([]);
  });
  test('rolls back', async () => {
    await migration.down();
    expect(ran).toEqual(['ALTER TABLE programs DROP COLUMN IF EXISTS picture_url']);
  });
});
