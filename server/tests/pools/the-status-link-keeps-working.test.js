'use strict';

/**
 * An applicant's link does not die because we emailed them again.
 *
 * There was one `access_token_hash` per application and every send replaced
 * it, so the link in "Application received" stopped working the moment the
 * assessment email went out. The applicant clicks the first email, lands on
 * "This link is not valid", and has no way back in: the resume path refuses
 * anyone already accepted.
 *
 * The last few links an applicant was sent all work, until the application's
 * token expiry. Rotation still happens — it just stops being destructive.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const emailService = require('../../src/services/emailService');
const assessmentService = require('../../src/services/assessmentService');
const pipeline = require('../../src/services/assessmentPipelineService');
const publicIntake = require('../../src/services/publicIntakeService');

let ctx;

/** Every status link we have emailed this address, oldest first. */
const linksTo = (email) => (emailService.sendEmail.mock?.calls || [])
  .filter(([m]) => m.to === email)
  .map(([m]) => (String(m.text || '').match(/apply\/status\/([^\s]+)/) || [])[1])
  .filter(Boolean)
  .map((t) => decodeURIComponent(t));

beforeEach(async () => {
  await seed.cleanDb();
  if (emailService.sendEmail.mockClear) emailService.sendEmail.mockClear();
  const admin = await seed.createAdmin();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const cohort = await models.Cohort.create({
    programId: program.id, name: 'Spring intake', status: 'open', publicSlug: 'spring', publicEnabled: true,
    levels: [], intakeFormSchema: [], assessmentMode: 'after_form', assessmentRequired: false,
  });
  const assessment = await assessmentService.createAssessment({ title: 'Commitment' }, admin.id);
  await assessmentService.setQuestions(assessment.id, [
    { type: 'true_false', prompt: 'Ready?', points: 1, correctOptionIds: ['true'] },
  ]);
  await assessmentService.updateAssessment(assessment.id, { status: 'published' });
  await models.CohortAssessment.create({ cohortId: cohort.id, assessmentId: assessment.id, level: null });
  ctx = { admin, program, cohort, assessment };
});

const applied = async () => {
  const out = await publicIntake.submitApplication('spring', {
    email: 'ada@test.com', firstName: 'Ada', lastName: 'L', responses: {},
  });
  return models.Application.findByPk(out.application.id);
};

it('the link from the first email still works after the assessment email', async () => {
  const application = await applied();
  const first = linksTo('ada@test.com')[0];
  expect(first).toBeTruthy();

  await pipeline.sendInvites(ctx.cohort.id, [application.id], ctx.admin);

  const all = linksTo('ada@test.com');
  expect(all.length).toBeGreaterThan(1);
  // Both the old one and the new one open the same application.
  await expect(publicIntake.getApplicationStatus(first)).resolves.toBeTruthy();
  await expect(publicIntake.getApplicationStatus(all[all.length - 1])).resolves.toBeTruthy();
});

it('keeps the recent ones, not every link ever issued', async () => {
  const application = await applied();
  const first = linksTo('ada@test.com')[0];
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await pipeline.sendInvites(ctx.cohort.id, [application.id], ctx.admin);
  }

  await expect(publicIntake.getApplicationStatus(first)).rejects.toThrow(/not valid/i);
  const all = linksTo('ada@test.com');
  await expect(publicIntake.getApplicationStatus(all[all.length - 1])).resolves.toBeTruthy();
});

it('refuses a link that was never issued', async () => {
  await applied();
  await expect(publicIntake.getApplicationStatus('nonsense-token')).rejects.toThrow(/not valid/i);
});

it('lets an accepted applicant ask for a new link', async () => {
  const application = await applied();
  await application.update({ status: 'accepted' });
  if (emailService.sendEmail.mockClear) emailService.sendEmail.mockClear();

  await publicIntake.resumeByEmail('spring', 'ada@test.com');

  const sent = linksTo('ada@test.com');
  expect(sent).toHaveLength(1);
  await expect(publicIntake.getApplicationStatus(sent[0])).resolves.toBeTruthy();
});

it('says nothing about an address it does not hold', async () => {
  const out = await publicIntake.resumeByEmail('spring', 'nobody@test.com');
  expect(out.ok).toBe(true);
  expect(linksTo('nobody@test.com')).toHaveLength(0);
});

it('sends a new link to somebody who only knows their email', async () => {
  const application = await applied();
  await application.update({ status: 'accepted' });
  if (emailService.sendEmail.mockClear) emailService.sendEmail.mockClear();

  await publicIntake.resendLinkByEmail('ada@test.com');

  const sent = linksTo('ada@test.com');
  expect(sent).toHaveLength(1);
  await expect(publicIntake.getApplicationStatus(sent[0])).resolves.toBeTruthy();
});

it('says the same thing for an address it has never seen', async () => {
  const out = await publicIntake.resendLinkByEmail('stranger@test.com');
  expect(out.ok).toBe(true);
  expect(linksTo('stranger@test.com')).toHaveLength(0);
});
