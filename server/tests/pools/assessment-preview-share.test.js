'use strict';

/**
 * An admin can share a read-only preview of an assessment with someone outside
 * Pathment, and switch it off again.
 *
 * The link is a capability: whoever holds it sees the paper. So what matters is
 * that it shows the applicant's view and nothing more (no points, no correct
 * answers, no rubrics), that switching it off really stops it, and that a new
 * link really kills the old one.
 */

const seed = require('../helpers/seed');
const assessmentService = require('../../src/services/assessmentService');

let assessment;

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  assessment = await assessmentService.createAssessment({ title: 'Intake', timeLimitMins: 45 }, admin.id);
  await assessmentService.setQuestions(assessment.id, [
    {
      type: 'mcq', prompt: 'What means Not Found?', points: 5,
      options: [{ id: 'a', label: '200' }, { id: 'b', label: '404' }], correctOptionIds: ['b'],
      config: { section: 'Fundamentals' },
    },
    { type: 'long_text', prompt: 'Describe a problem.', points: 15, rubric: 'Root cause, not symptom.' },
  ]);
});

const notFound = (token) => expect(assessmentService.getSharedPreview(token)).rejects.toMatchObject({ statusCode: 404 });

it('is off until an admin turns it on', async () => {
  const fresh = await assessmentService.getAssessment(assessment.id);
  expect(fresh.previewShareEnabled).toBe(false);
  expect(fresh.previewShareToken).toBeNull();
});

it('shows the applicant view and nothing an applicant may not see', async () => {
  const { token, enabled } = await assessmentService.setPreviewShare(assessment.id, { enabled: true });
  expect(enabled).toBe(true);
  expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);

  const { assessment: shared } = await assessmentService.getSharedPreview(token);
  expect(shared.title).toBe('Intake');
  expect(shared.timeLimitMins).toBe(45);
  expect(shared.questions.map((q) => q.prompt)).toEqual(['What means Not Found?', 'Describe a problem.']);
  expect(shared.questions[0].config.section).toBe('Fundamentals');

  const body = JSON.stringify(shared);
  expect(body).not.toMatch(/correctOptionIds|"points"|rubric|Root cause|aiRubric|previewShareToken/);
});

it('stops working when switched off, and the same link comes back when switched on', async () => {
  const { token } = await assessmentService.setPreviewShare(assessment.id, { enabled: true });
  await assessmentService.setPreviewShare(assessment.id, { enabled: false });
  await notFound(token);

  const again = await assessmentService.setPreviewShare(assessment.id, { enabled: true });
  expect(again.token).toBe(token);
  await expect(assessmentService.getSharedPreview(token)).resolves.toBeTruthy();
});

it('a new link kills every copy of the old one', async () => {
  const { token: old } = await assessmentService.setPreviewShare(assessment.id, { enabled: true });
  const { token: fresh } = await assessmentService.setPreviewShare(assessment.id, { regenerate: true });
  expect(fresh).not.toBe(old);
  await notFound(old);
  await expect(assessmentService.getSharedPreview(fresh)).resolves.toBeTruthy();
});

it('answers a made-up token exactly as a revoked one', async () => {
  await assessmentService.setPreviewShare(assessment.id, { enabled: true });
  await notFound('');
  await notFound('short');
  await notFound("x' OR '1'='1");
  await notFound('A'.repeat(32));
});

it('refuses a non-boolean switch', async () => {
  await expect(assessmentService.setPreviewShare(assessment.id, { enabled: 'yes' })).rejects.toMatchObject({ statusCode: 400 });
});
