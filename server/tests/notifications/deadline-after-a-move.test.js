'use strict';

/**
 * A task moved to another clan with its mentee is a new row chained to the old
 * one (`continuedFromTaskId`). The deadline notices are deduped per task, so a
 * copy looked like a stranger: after the Female's clan move of 2026-12-11, 14
 * mentees were emailed "deadline passed" again, months late, for tasks they
 * had already been told about. A copy whose earlier task was already told is
 * now left alone; a copy whose earlier task never was still gets its notice.
 */

const { models } = require('../../src/db');
const scheduler = require('../../src/services/notificationScheduler');
const orchestrator = require('../../src/services/notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../../src/config/notificationMatrix');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const {
  cleanDb, createAdmin, createMentor, createMentee, createProgram, createClan,
} = require('../helpers/seed');

let mentee, mentor, oldClan, newClan, step, org;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await cleanDb();
  orchestrator.dispatch.mockClear();
  const admin = await createAdmin({ email: 'dl-admin@test.com' });
  mentor = await createMentor({ email: 'dl-mentor@test.com' });
  mentee = await createMentee({ email: 'dl-mentee@test.com' });
  const program = await createProgram({ createdBy: admin.id, name: 'Deadlines' });
  oldClan = await createClan({ programId: program.id, leadMentor: mentor, name: 'Old' });
  newClan = await createClan({ programId: program.id, leadMentor: mentor, name: 'New' });
  org = oldClan.organizationId;
  const roadmap = await models.Roadmap.create({ programId: program.id, name: 'R', createdBy: mentor.id });
  step = await models.RoadmapTask.create({ roadmapId: roadmap.id, title: 'Build', type: 'assignment', taskOrder: 1, description: 'd', difficulty: 'easy', deliverable: 'x' });
});

const task = (over) => models.AssignedTask.create({
  menteeId: mentee.id, mentorId: mentor.id, roadmapTaskId: step.id, assignedAt: new Date(Date.now() - 30 * DAY), ...over,
}, { validate: false });

const told = (taskId, title) => models.Notification.create({
  userId: mentee.id, type: 'task', title, message: 'm', relatedEntityType: 'assigned_task', relatedEntityId: taskId,
});

const notifiedIds = (eventKey) => orchestrator.dispatch.mock.calls.map(([a]) => a)
  .filter((a) => a.eventKey === eventKey && a.recipients[0].userId === mentee.id)
  .map((a) => a.payload.relatedEntityId);

const as = (fn) => runWithRequestContext({ organizationId: org }, fn);

it('does not tell a mentee again about a deadline that passed before their move', async () => {
  const due = new Date(Date.now() - 10 * DAY);
  const original = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due });
  await told(original.id, 'Task deadline passed');
  const copy = await task({ clanId: newClan.id, status: 'in_progress', dueDate: due, continuedFromTaskId: original.id });

  await as(() => scheduler.notifyDeadlinePassed());
  expect(notifiedIds(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED)).not.toContain(copy.id);
});

it('counts an email on record as told, when the in-app notice is gone', async () => {
  const due = new Date(Date.now() - 10 * DAY);
  const original = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due });
  await models.EmailQueue.create({
    recipientId: mentee.id, recipientEmail: 'dl-mentee@test.com', subject: 's', bodyHtml: 'b', emailType: 'submission_deadline_passed',
    status: 'sent', organizationId: org, metadata: { relatedEntityType: 'assigned_task', relatedEntityId: original.id },
  }, { validate: false });
  const copy = await task({ clanId: newClan.id, status: 'in_progress', dueDate: due, continuedFromTaskId: original.id });

  await as(() => scheduler.notifyDeadlinePassed());
  expect(notifiedIds(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED)).not.toContain(copy.id);
});

it('follows a task moved twice', async () => {
  const due = new Date(Date.now() - 10 * DAY);
  const first = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due });
  await told(first.id, 'Task deadline passed');
  const middle = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due, continuedFromTaskId: first.id });
  const last = await task({ clanId: newClan.id, status: 'assigned', dueDate: due, continuedFromTaskId: middle.id });

  await as(() => scheduler.notifyDeadlinePassed());
  expect(notifiedIds(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED)).not.toContain(last.id);
});

it('still tells them when the earlier task never got the notice', async () => {
  const due = new Date(Date.now() - 10 * DAY);
  const original = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due });
  // Told it was approaching, not that it passed: a different notice.
  await told(original.id, 'Task deadline approaching');
  const copy = await task({ clanId: newClan.id, status: 'in_progress', dueDate: due, continuedFromTaskId: original.id });

  await as(() => scheduler.notifyDeadlinePassed());
  expect(notifiedIds(NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED)).toContain(copy.id);
});

it('does the same for "deadline approaching"', async () => {
  const due = new Date(Date.now() + 6 * 60 * 60 * 1000);
  const original = await task({ clanId: oldClan.id, status: 'cancelled', dueDate: due });
  await told(original.id, 'Task deadline approaching');
  const copy = await task({ clanId: newClan.id, status: 'assigned', dueDate: due, continuedFromTaskId: original.id });
  const fresh = await task({ clanId: newClan.id, status: 'assigned', dueDate: due });

  await as(() => scheduler.notifyDeadlineApproaching());
  const ids = notifiedIds(NOTIFICATION_EVENTS.TASK_DEADLINE_APPROACHING);
  expect(ids).not.toContain(copy.id);
  expect(ids).toContain(fresh.id);
});
