'use strict';

/**
 * Sending the assessment can copy other people in. They get one summary of the
 * send, and never an applicant's private link: whoever has that link can open
 * and start the assessment. The rows are stubbed, so no database is needed.
 */
const { models } = require('../../src/db');
const pipeline = require('../../src/services/assessmentPipelineService');
const publicIntake = require('../../src/services/publicIntakeService');
const assessmentService = require('../../src/services/assessmentService');
const emailService = require('../../src/services/emailService');

const actor = { firstName: 'Ada', lastName: 'Admin' };
let apps; let now; let queued; let wasEnabled;

const people = (n) => Array.from({ length: n }, (_, i) => ({
  id: `a${i}`, email: `p${i}@example.test`, firstName: `Person${i}`, status: 'pending',
  update: jest.fn(async function update(p) { Object.assign(this, p); }),
}));

beforeEach(() => {
  now = []; queued = [];
  wasEnabled = emailService.enabled; emailService.enabled = true;
  jest.spyOn(models.Cohort, 'findByPk').mockResolvedValue({ id: 'c', name: 'Intake', timezone: 'Asia/Gaza', program: { name: 'Qantara' } });
  jest.spyOn(models.Application, 'findOne').mockImplementation(async ({ where }) => apps.find((a) => a.id === where.id) || null);
  jest.spyOn(models.AssessmentSubmission, 'findOne').mockResolvedValue(null);
  jest.spyOn(models.Assessment, 'findByPk').mockResolvedValue({ id: 'q', title: 'Level test', timeLimitMins: 60, enforceTimeLimit: true, status: 'published' });
  jest.spyOn(assessmentService, 'ensureAssignedAssessment').mockResolvedValue('q');
  jest.spyOn(publicIntake, 'issueAccessToken').mockImplementation(async (a) => `secret-${a.id}`);
  emailService.isSuppressed = jest.fn().mockResolvedValue(null); // not on the shared stand-in from tests/setup.js
  jest.spyOn(emailService, 'sendEmail').mockImplementation(async (m) => { now.push(m); return { sent: true }; });
  jest.spyOn(emailService, 'enqueue').mockImplementation(async (m) => { queued.push(m); return { queued: true }; });
});
afterEach(() => { jest.restoreAllMocks(); emailService.enabled = wasEnabled; delete emailService.isSuppressed; });

const send = (copyTo) => pipeline.sendInvites('c', apps.map((a) => a.id), actor, { copyTo });
const summaries = () => queued.filter((m) => m.emailType === 'intake_assessment_summary');

it('sends each person copied one summary, without any private link', async () => {
  apps = people(2);
  apps.push({ ...people(1)[0], id: 'gone', email: 'gone@example.test', status: 'withdrawn' });
  const out = await send(['Boss@Example.test', 'boss@example.test', 'lead@example.test']);
  expect(out.copied).toEqual([{ email: 'boss@example.test' }, { email: 'lead@example.test' }]);
  expect(summaries().map((m) => m.to)).toEqual(['boss@example.test', 'lead@example.test']);
  const { text, html, subject } = summaries()[0];
  expect(subject).toMatch(/2 applicants for Qantara/);
  for (const body of [text, html]) {
    expect(body).toMatch(/Ada Admin sent the Level test for/);
    expect(body).toMatch(/p0@example\.test/);
    expect(body).toMatch(/gone@example\.test\): Application is withdrawn/);
    expect(body).toMatch(/60 minutes/);
    expect(body).not.toMatch(/secret-|https?:/);
  }
  // The applicants' own emails still carry their link, and mention no one else.
  expect(now).toHaveLength(2);
  expect(now[0].text).toMatch(/secret-a0/);
  expect(now[0].text).not.toMatch(/boss|lead@/);
});

it('escapes what applicants typed', async () => {
  apps = people(1); apps[0].firstName = '<img src=x>';
  await send(['boss@example.test']);
  expect(summaries()[0].html).not.toMatch(/<img/);
});

it('sends nothing at all when an address to copy is wrong', async () => {
  apps = people(1);
  await expect(send(['not-an-email'])).rejects.toThrow(/not a valid email/);
  await expect(send(Array.from({ length: 11 }, (_, i) => `x${i}@example.test`))).rejects.toThrow(/at most 10/);
  expect([...now, ...queued]).toEqual([]);
});

it('sends no copy when nobody is copied, or when no applicant was sent anything', async () => {
  apps = people(1);
  expect((await send()).copied).toEqual([]);
  apps[0].status = 'rejected';
  expect((await send(['boss@example.test'])).copied).toEqual([]);
  expect(summaries()).toEqual([]);
});

it('a copy that fails does not undo the send', async () => {
  apps = people(1);
  emailService.enqueue.mockRejectedValue(new Error('down'));
  await expect(send(['boss@example.test'])).resolves.toMatchObject({ sent: [{ email: 'p0@example.test' }], copied: [{ email: 'boss@example.test', warning: 'down' }] });
});

it('queues a large send instead of making the page wait, and still reports a bounced address', async () => {
  apps = people(8);
  emailService.isSuppressed.mockImplementation(async (e) => (e === 'p3@example.test' ? 'bounce' : null));
  const out = await send(['boss@example.test']);
  expect(now).toEqual([]);
  expect(queued.filter((m) => m.emailType === 'intake_assessment_invite')).toHaveLength(7);
  expect(out.sent).toHaveLength(8);
  expect(out.sent.filter((p) => p.warning)).toEqual([expect.objectContaining({ email: 'p3@example.test' })]);
  expect(summaries()[0].text).toMatch(/Sent to 7 applicants[\s\S]*Not sent to 1 applicant\n- Person3/);
});
