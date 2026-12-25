'use strict';

/**
 * Deadline notices against the REAL orchestrator. The shared setup stubs
 * `dispatch`, so a suite built on it can only see that the scheduler asked for
 * a notice, not that the dedupe inside `dispatch` then dropped it. That is how
 * this went unnoticed: "New task assigned" and both deadline notices are type
 * `task` on the same `assigned_task`, so the first one silenced the other two.
 */

jest.mock('../../src/services/notificationOrchestrator', () =>
  jest.requireActual('../../src/services/notificationOrchestrator'));

const { models } = require('../../src/db');
const scheduler = require('../../src/services/notificationScheduler');
const emailService = require('../../src/services/emailService');
const { NOTIFICATION_EVENTS } = require('../../src/config/notificationMatrix');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const {
  cleanDb, createAdmin, createMentor, createMentee, createProgram, createClan,
} = require('../helpers/seed');

const HOUR = 60 * 60 * 1000;
const APPROACHING = 'Task deadline approaching';
const PASSED = 'Task deadline passed';

let mentor, mentee, clan, step, org, emailsFlag;

beforeAll(() => {
  emailsFlag = process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED;
  process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED = 'true';
});
afterAll(() => {
  if (emailsFlag === undefined) delete process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED;
  else process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED = emailsFlag;
});

beforeEach(async () => {
  await cleanDb();
  emailService.enqueue.mockClear();
  const admin = await createAdmin({ email: 'dn-admin@test.com' });
  mentor = await createMentor({ email: 'dn-mentor@test.com' });
  mentee = await createMentee({ email: 'dn-mentee@test.com' });
  const program = await createProgram({ createdBy: admin.id, name: 'Deadlines' });
  clan = await createClan({ programId: program.id, leadMentor: mentor, mentees: [mentee], name: 'Clan' });
  org = clan.organizationId;
  const roadmap = await models.Roadmap.create({ programId: program.id, name: 'R', createdBy: mentor.id });
  step = await models.RoadmapTask.create({ roadmapId: roadmap.id, title: 'Build', type: 'assignment', taskOrder: 1, description: 'd', difficulty: 'easy', deliverable: 'x' });
});

const as = (fn) => runWithRequestContext({ organizationId: org }, fn);
const runApproaching = () => as(() => scheduler.notifyDeadlineApproaching());
const runPassed = () => as(() => scheduler.notifyDeadlinePassed());

const taskRow = (dueInHours) => ({
  menteeId: mentee.id, mentorId: mentor.id, roadmapTaskId: step.id, clanId: clan.id, organizationId: org,
  status: 'assigned', assignedAt: new Date(Date.now() - 720 * HOUR), dueDate: new Date(Date.now() + dueInHours * HOUR),
});

const notice = (taskId, title, userId = mentee.id) => models.Notification.create({
  userId, type: 'task', title, message: 'm', relatedEntityType: 'assigned_task', relatedEntityId: taskId,
});

/** A task the way a mentee really has one: they were told it was assigned. */
const assignedTask = async (dueInHours) => {
  const task = await models.AssignedTask.create(taskRow(dueInHours), { validate: false });
  await notice(task.id, 'New task assigned');
  return task;
};

const countOf = (title, taskId, userId = mentee.id) =>
  models.Notification.count({ where: { userId, title, relatedEntityId: taskId } });

const emailsOf = (eventKey, taskId, userId = mentee.id) => emailService.enqueue.mock.calls
  .map(([mail]) => mail)
  .filter((mail) => mail.emailType === eventKey && mail.recipientId === userId && mail.metadata.relatedEntityId === taskId)
  .length;

it('tells a mentee the deadline is approaching, though they were told the task was assigned', async () => {
  const task = await assignedTask(6);
  await runApproaching();
  expect(await countOf(APPROACHING, task.id)).toBe(1);
  expect(emailsOf(NOTIFICATION_EVENTS.TASK_DEADLINE_APPROACHING, task.id)).toBe(1);
});

it('tells the mentee and the mentor it passed, though the mentee heard it was assigned and approaching', async () => {
  const task = await assignedTask(-2);
  await notice(task.id, APPROACHING);
  // The mentor's bell already carries something else about this task.
  await notice(task.id, 'Task submitted', mentor.id);
  await runPassed();
  for (const user of [mentee, mentor]) {
    expect(await countOf(PASSED, task.id, user.id)).toBe(1);
    expect(emailsOf(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED, task.id, user.id)).toBe(1);
  }
});

it('says each notice once, however many times the scheduler runs', async () => {
  const soon = await assignedTask(6);
  const late = await assignedTask(-2);
  for (let i = 0; i < 3; i += 1) {
    await runApproaching();
    await runPassed();
  }
  expect(await countOf(APPROACHING, soon.id)).toBe(1);
  expect(await countOf(PASSED, late.id)).toBe(1);
  expect(await countOf(PASSED, late.id, mentor.id)).toBe(1);
});

it('does not bring a notice back after the mentee cleared it, when its email is on record', async () => {
  const task = await assignedTask(-2);
  await models.EmailQueue.create({
    recipientId: mentee.id, recipientEmail: 'dn-mentee@test.com', subject: 's', bodyHtml: 'b',
    emailType: NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED, status: 'sent',
    metadata: { relatedEntityType: 'assigned_task', relatedEntityId: task.id },
  }, { validate: false });
  await runPassed();
  expect(await countOf(PASSED, task.id)).toBe(0);
});

const pause = (user, inClan = clan) => models.ClanMembership.update(
  { status: 'paused', pausedAt: new Date() },
  { where: { userId: user.id, clanId: inClan.id, role: 'mentee' } },
);

it('leaves a paused mentee alone, and still tells their mentor', async () => {
  const soon = await assignedTask(6);
  const late = await assignedTask(-2);
  await pause(mentee);
  await runApproaching();
  await runPassed();
  expect(await countOf(APPROACHING, soon.id)).toBe(0);
  expect(await countOf(PASSED, late.id)).toBe(0);
  expect(emailService.enqueue.mock.calls.filter(([mail]) => mail.recipientId === mentee.id)).toHaveLength(0);
  expect(await countOf(PASSED, late.id, mentor.id)).toBe(1);
});

it('still tells a mentee who is paused in another clan', async () => {
  const other = await createClan({ programId: clan.programId, leadMentor: mentor, mentees: [mentee], name: 'Other' });
  await pause(mentee, other);
  const late = await assignedTask(-2);
  await runPassed();
  expect(await countOf(PASSED, late.id)).toBe(1);
});

it('says nothing to a mentee who already handed the work in', async () => {
  const soon = await assignedTask(6);
  const late = await assignedTask(-2);
  await models.AssignedTask.update({ status: 'submitted' }, { where: { id: [soon.id, late.id] } });
  await runApproaching();
  await runPassed();
  expect(await countOf(APPROACHING, soon.id)).toBe(0);
  expect(await countOf(PASSED, late.id)).toBe(0);
  expect(await countOf(PASSED, late.id, mentor.id)).toBe(1);
});

it.each([
  ['approaching', 6, APPROACHING, runApproaching],
  ['passed', -2, PASSED, runPassed],
])('does not let 200 tasks of a paused mentee hold up everybody else (%s)', async (_name, dueInHours, title, run) => {
  const away = await createMentee({ email: 'dn-away@test.com' });
  await models.ClanMembership.create({ organizationId: org, clanId: clan.id, userId: away.id, role: 'mentee', status: 'paused' });
  await models.AssignedTask.bulkCreate(Array.from({ length: 200 }, () => ({ ...taskRow(dueInHours), menteeId: away.id })), { validate: false });
  const task = await models.AssignedTask.create(taskRow(dueInHours + 1), { validate: false });
  await run();
  expect(await countOf(title, task.id)).toBe(1);
  expect(await models.Notification.count({ where: { userId: away.id } })).toBe(0);
});

it('stays quiet about old deadlines nobody was told about at the time', async () => {
  const task = await assignedTask(-30 * 24);
  await runPassed();
  expect(await countOf(PASSED, task.id)).toBe(0);
  expect(emailsOf(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED, task.id)).toBe(0);
});

it.each([
  ['approaching', 6, APPROACHING, runApproaching],
  ['passed', -2, PASSED, runPassed],
])('reaches new tasks queued behind 200 already told about (%s)', async (_name, dueInHours, title, run) => {
  const told = await models.AssignedTask.bulkCreate(Array.from({ length: 200 }, () => taskRow(dueInHours)), { validate: false });
  await models.Notification.bulkCreate(told.map((t) => ({
    organizationId: org, userId: mentee.id, type: 'task', title, message: 'm', relatedEntityType: 'assigned_task', relatedEntityId: t.id,
  })));
  // Due a little later, so they sort after the 200.
  const fresh = await models.AssignedTask.bulkCreate(Array.from({ length: 5 }, () => taskRow(dueInHours + 1)), { validate: false });
  await run();
  expect(await countOf(title, fresh.map((t) => t.id))).toBe(5);
});
