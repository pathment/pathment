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

  it('still skips a row with no usable email, and says why', async () => {
    const report = await applicationService.importApplications(ctx.cohort.id, [{ Name: 'No Mail', Email: '' }], ctx.admin.id);
    expect(report.created).toBe(0);
    expect(report.skipped).toEqual([{ email: '(blank)', reason: 'Invalid or missing email' }]);
  });
});
