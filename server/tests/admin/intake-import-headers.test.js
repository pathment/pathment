'use strict';

/**
 * Importing applicants into an intake reads the columns a person actually
 * typed. A sheet whose header says "Email" / "First name" / "Phone" (the
 * intake form's own labels) used to skip every row as "Invalid or missing
 * email", because the lookup only knew lowercase "email".
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const applicationService = require('../../src/services/applicationService');

let ctx;

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Bootcamp' });
  const cohort = await models.Cohort.create({
    programId: program.id, name: 'Intake', status: 'open', levels: [], intakeFormSchema: [],
  });
  ctx = { admin, cohort };
});

describe('intake CSV import', () => {
  it('matches headers regardless of case, spaces and a BOM', async () => {
    const rows = [
      { '﻿First name': 'Asra', 'Last name': 'Tahir', Email: 'Asra@Example.com', Phone: '0320', 'Your level': 'Beginner' },
      { 'FIRST_NAME': 'Hafiza', 'last-name': 'Shabbir', 'E-mail Address': 'h@example.com' },
    ];

    const report = await applicationService.importApplications(ctx.cohort.id, rows, ctx.admin.id);

    expect(report).toMatchObject({ created: 2, updated: 0, skipped: [] });
    const asra = await models.Application.findOne({ where: { cohortId: ctx.cohort.id, email: 'asra@example.com' } });
    expect(asra).toMatchObject({ firstName: 'Asra', lastName: 'Tahir', phone: '0320', source: 'import' });
    expect(asra.responses['Your level']).toBe('Beginner');
    const hafiza = await models.Application.findOne({ where: { cohortId: ctx.cohort.id, email: 'h@example.com' } });
    expect(hafiza).toMatchObject({ firstName: 'Hafiza', lastName: 'Shabbir' });
  });

  it('takes the applicant\'s own level from the sheet, and fills it in on re-import', async () => {
    await ctx.cohort.update({ levels: [{ key: 'beginner', label: 'Beginner' }, { key: 'advance', label: 'Advance' }] });
    const before = await models.Application.create({ cohortId: ctx.cohort.id, email: 'old@example.com', source: 'import', status: 'pending', responses: {} });
    const reviewed = await models.Application.create({
      cohortId: ctx.cohort.id, email: 'rev@example.com', source: 'import', status: 'pending', responses: {},
      level: 'advance', selfSelectedLevel: 'beginner', levelSource: 'ai',
    });

    await applicationService.importApplications(ctx.cohort.id, [
      { Email: 'new@example.com', 'Your level': 'Beginner' },
      { Email: 'old@example.com', 'Your level': 'ADVANCE ' },
      { Email: 'rev@example.com', 'Your level': 'Beginner' },
      { Email: 'odd@example.com', 'Your level': 'Expert' },
    ], ctx.admin.id);

    const fresh = await models.Application.findOne({ where: { cohortId: ctx.cohort.id, email: 'new@example.com' } });
    expect(fresh).toMatchObject({ level: 'beginner', selfSelectedLevel: 'beginner', levelSource: 'self' });
    expect(await before.reload()).toMatchObject({ level: 'advance', selfSelectedLevel: 'advance', levelSource: 'self' });
    // A level the review set is left alone.
    expect(await reviewed.reload()).toMatchObject({ level: 'advance', selfSelectedLevel: 'beginner', levelSource: 'ai' });
    const odd = await models.Application.findOne({ where: { cohortId: ctx.cohort.id, email: 'odd@example.com' } });
    expect(odd.level).toBeNull();
  });

  it('still skips a row with no usable email, and says why', async () => {
    const report = await applicationService.importApplications(ctx.cohort.id, [{ Name: 'No Mail', Email: '' }], ctx.admin.id);
    expect(report.created).toBe(0);
    expect(report.skipped).toEqual([{ email: '(blank)', reason: 'Invalid or missing email' }]);
  });
});
