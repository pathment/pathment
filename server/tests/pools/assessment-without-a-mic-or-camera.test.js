'use strict';

/**
 * An applicant whose device has no microphone or camera can still take the
 * assessment.
 *
 * Many applicants apply from a phone, a shared lab machine or a laptop with a
 * broken mic. A video or voice question used to stop them outright: the start
 * was refused on a browser that could not record, and submit was refused
 * without a recording. Now each recorded question can be answered by TYPING
 * instead — on by default, switched off per question with
 * `config.allowTyped: false` — and the reviewer sees that it was typed and why.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const emailService = require('../../src/services/emailService');
const assessmentService = require('../../src/services/assessmentService');
const pipeline = require('../../src/services/assessmentPipelineService');
const publicIntake = require('../../src/services/publicIntakeService');

let ctx;

const tokenFor = (email) => {
  const calls = (emailService.sendEmail.mock?.calls || []).filter(([m]) => m.to === email);
  const text = calls[calls.length - 1]?.[0]?.text || '';
  const m = text.match(/apply\/status\/([^\s]+)/);
  return m ? decodeURIComponent(m[1]) : null;
};

async function publish(questions, extra = {}) {
  const a = await assessmentService.createAssessment({ title: 'Paper', ...extra }, ctx.admin.id);
  await assessmentService.setQuestions(a.id, questions);
  await assessmentService.updateAssessment(a.id, { status: 'published' });
  return assessmentService.getAssessment(a.id);
}

async function applicant(assessment) {
  await models.Cohort.update({ assessmentId: assessment.id }, { where: { id: ctx.cohort.id } });
  const application = await models.Application.create({
    cohortId: ctx.cohort.id, email: 'sam@test.com', firstName: 'Sam', lastName: 'A',
    status: 'pending', source: 'public_link', responses: {},
  });
  await pipeline.sendInvites(ctx.cohort.id, [application.id], ctx.admin);
  return { application, token: tokenFor('sam@test.com') };
}

const video = (config = {}) => ({ type: 'video', prompt: 'Tell us about a project', points: 5, required: true, config: { maxRecordingSeconds: 60, ...config } });
const audio = (config = {}) => ({ type: 'audio', prompt: 'Say hello', points: 5, required: true, config: { maxRecordingSeconds: 60, ...config } });

beforeEach(async () => {
  await seed.cleanDb();
  if (emailService.sendEmail.mockClear) emailService.sendEmail.mockClear();
  const admin = await seed.createAdmin();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const cohort = await models.Cohort.create({
    programId: program.id, name: 'Spring intake', status: 'open', levels: [], assessmentMode: 'on_invite',
  });
  ctx = { admin, program, cohort };
});

describe('typing instead of recording', () => {
  it('is on by default and stored only when an admin switches it off', async () => {
    const paper = await publish([video(), audio({ allowTyped: false }), { type: 'short_text', prompt: 'Name', config: { allowTyped: false } }]);
    const [v, a, t] = paper.questions;
    expect(v.config.allowTyped).toBeUndefined();
    expect(a.config.allowTyped).toBe(false);
    expect(t.config.allowTyped).toBeUndefined();
  });

  it('accepts a typed answer to a required recorded question', () => {
    const questions = [{ id: 'q1', ...video() }, { id: 'q2', ...audio() }];
    expect(() => assessmentService.validateAnswers(questions, {
      q1: { text: 'I built a booking API', typedInstead: true, typedReason: 'no_camera' },
      q2: { text: 'Hello', typedInstead: true, typedReason: 'no_mic' },
    })).not.toThrow();
  });

  it('still refuses nothing at all, and refuses typing where it is switched off', () => {
    expect(() => assessmentService.validateAnswers([{ id: 'q1', ...video() }], { q1: { text: '   ' } })).toThrow(/required/);
    expect(() => assessmentService.validateAnswers([{ id: 'q1', ...video({ allowTyped: false }) }], { q1: { text: 'typed' } })).toThrow(/required/);
  });

  it('lets a browser that cannot record start, when every video question can be typed', async () => {
    const { token } = await applicant(await publish([video()]));
    await expect(publicIntake.startAssessment(token, { capabilities: [] })).resolves.toMatchObject({ status: 'in_progress' });
  });

  it('submits with typed answers, and the AI reads what they typed', async () => {
    const paper = await publish([video(), audio()]);
    const { application, token } = await applicant(paper);
    const [v, a] = paper.questions;

    await publicIntake.submitAssessment(token, {
      [v.id]: { text: 'I built a booking API', typedInstead: true, typedReason: 'no_camera' },
      [a.id]: { text: 'Hello there', typedInstead: true, typedReason: 'no_mic' },
    });

    const sub = await models.AssessmentSubmission.findOne({ where: { applicationId: application.id } });
    expect(sub.status).toBe('submitted');
    expect(sub.answers[v.id]).toMatchObject({ text: 'I built a booking API', typedInstead: true, typedReason: 'no_camera' });
    expect(sub.answers[v.id].videoUrl).toBeUndefined();
    expect(assessmentService._answerText(v, sub.answers[v.id])).toBe('I built a booking API');
  });

  it('reads the captions of a real recording, not a stale typed draft', () => {
    const q = { id: 'q1', ...video() };
    expect(assessmentService._answerText(q, { videoUrl: 'https://x/v.webm', transcript: 'spoken', text: 'typed' })).toBe('spoken');
  });
});
