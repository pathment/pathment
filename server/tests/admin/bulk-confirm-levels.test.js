'use strict';

/**
 * Approving many applicants' levels at once.
 *
 * After the level review suggested a level for two hundred applicants, the
 * only way to accept them was one by one. The admin also needs to choose
 * which level: on an imported intake the review said Beginner for people who
 * picked Intermediate on the form, whose answer sits only in the raw
 * "Your level" response.
 */
const { models } = require('../../src/db');
const levels = require('../../src/services/levelRecommendationService');
const { cleanDb, createAdmin, createProgram } = require('../helpers/seed');

describe('bulk approve levels', () => {
  let admin, cohort, a, b, c;

  beforeEach(async () => {
    await cleanDb();
    admin = await createAdmin({ email: 'admin@test.com' });
    const program = await createProgram({ createdBy: admin.id });
    cohort = await models.Cohort.create({
      programId: program.id, name: 'Intake', status: 'open', createdBy: admin.id, intakeFormSchema: [],
      levels: [{ key: 'beginner', label: 'Beginner' }, { key: 'intermediate', label: 'Intermediate' }],
    });
    const app = (email, extra) => models.Application.create({ cohortId: cohort.id, email, firstName: 'A', lastName: 'B', ...extra });
    a = await app('a@test.com', { recommendedLevel: 'beginner', responses: { 'Your level': 'Intermediate' } });
    b = await app('b@test.com', { recommendedLevel: 'intermediate', selfSelectedLevel: 'intermediate' });
    c = await app('c@test.com', { responses: {} });
  });

  it('previews without writing', async () => {
    const r = await levels.bulkConfirmLevels(cohort.id, [a.id, b.id, c.id], { use: 'recommended', dry: true }, admin.id);
    expect(r).toMatchObject({ toApprove: 2, byLevel: { beginner: 1, intermediate: 1 } });
    expect(r.skipped).toEqual([expect.objectContaining({ id: c.id })]);
    expect((await a.reload()).levelConfirmedAt).toBeNull();
  });

  it("approves each applicant's own answer, read from the raw response when that is all there is", async () => {
    const r = await levels.bulkConfirmLevels(cohort.id, [a.id, b.id], { use: 'self' }, admin.id);
    expect(r.approved).toBe(2);
    await a.reload();
    expect(a.level).toBe('intermediate');
    expect(a.selfSelectedLevel).toBe('intermediate');
    expect(a.levelConfirmedAt).not.toBeNull();
  });

  it('sets one level for everyone, and refuses a level the intake does not have', async () => {
    await levels.bulkConfirmLevels(cohort.id, [a.id, c.id], { use: 'level', level: 'beginner' }, admin.id);
    expect((await c.reload()).level).toBe('beginner');
    await expect(levels.bulkConfirmLevels(cohort.id, [a.id], { use: 'level', level: 'expert' }, admin.id)).rejects.toThrow();
  });
});
