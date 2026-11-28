'use strict';

/**
 * The paper is not theirs until they have been told about it.
 *
 * On an intake that reviews before papering, the level decides the paper, so
 * the paper is assigned a moment after the form is submitted and sent by
 * email. `issueAssessment` returned early when an application already carried
 * an assigned paper — which reads as "already done" but means only "already
 * chosen". Opening the status link assigns one lazily, so an applicant who
 * clicked the link in their first email beat the pipeline to it and was never
 * sent the assessment at all. The send is claimed atomically; that claim, not
 * the presence of a paper, is what makes this run once.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const emailService = require('../../src/services/emailService');
const assessmentService = require('../../src/services/assessmentService');
const publicIntake = require('../../src/services/publicIntakeService');

const LEVELS = [{ key: 'beginner', label: 'Beginner' }];
let ctx;

const invites = (email) => (emailService.sendEmail.mock?.calls || [])
  .filter(([m]) => m.to === email && /assessment/i.test(`${m.subject} ${m.text || ''}`));

beforeEach(async () => {
  await seed.cleanDb();
  if (emailService.sendEmail.mockClear) emailService.sendEmail.mockClear();
  const admin = await seed.createAdmin();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const cohort = await models.Cohort.create({
    programId: program.id, name: 'Spring intake', status: 'open',
    levels: LEVELS, assessmentMode: 'after_form', assessmentRequired: false,
  });
  const assessment = await assessmentService.createAssessment({ title: 'Commitment' }, admin.id);
  await assessmentService.setQuestions(assessment.id, [
    { type: 'true_false', prompt: 'Ready?', points: 1, correctOptionIds: ['true'] },
  ]);
  await assessmentService.updateAssessment(assessment.id, { status: 'published' });
  await models.CohortAssessment.create({ cohortId: cohort.id, assessmentId: assessment.id, level: 'beginner' });
  ctx = { admin, program, cohort, assessment };
});

const applicant = () => models.Application.create({
  cohortId: ctx.cohort.id, email: 'ada@test.com', firstName: 'Ada', lastName: 'L',
  level: 'beginner', selfSelectedLevel: 'beginner', status: 'pending',
  source: 'public_link', responses: {},
});

it('emails the paper even when the applicant already picked it up from their status page', async () => {
  const application = await applicant();
  // The status page assigns lazily — this is the applicant opening the link in
  // their "application received" email before the pipeline got there.
  await application.update({ assignedAssessmentId: ctx.assessment.id });

  await publicIntake.issueAssessment(application.id);

  expect(invites('ada@test.com')).toHaveLength(1);
  expect((await application.reload()).assessmentInvitedAt).toBeTruthy();
});

it('sends it once, however many times the chain is replayed', async () => {
  const application = await applicant();

  await publicIntake.issueAssessment(application.id);
  await publicIntake.issueAssessment(application.id);
  await publicIntake.issueAssessment(application.id);

  expect(invites('ada@test.com')).toHaveLength(1);
});

it('leaves an invite-first intake to the admin', async () => {
  await ctx.cohort.update({ assessmentMode: 'on_invite' });
  const application = await applicant();

  await publicIntake.issueAssessment(application.id);

  expect(invites('ada@test.com')).toHaveLength(0);
  expect((await application.reload()).assessmentInvitedAt).toBeNull();
});
