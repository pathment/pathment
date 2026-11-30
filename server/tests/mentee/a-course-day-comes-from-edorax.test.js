'use strict';

/**
 * A course task's daily log is read, not typed.
 *
 * The work for a course task happens on Edorax, which already records what
 * the learner did each day: how long they were active, which chapters they
 * finished and what each sitting was spent on. Asking the mentee to type that
 * into Pathment as well produces a worse copy of something we can simply
 * read — and a mentor comparing a typed "worked on the course today" against
 * nothing at all learns less than they would from the real days.
 *
 * So `task_progress_entries` — already one row per task per day, already shown
 * in the mentee's drawer, the mentor's review drawer and now the round review
 * — is filled from Edorax for course tasks. A synced day carries
 * `source: 'edorax'` and belongs to the person it measures, not to them: they
 * cannot edit or delete it, and a mentor must not read it as a self-report.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const courseService = require('../../src/services/courseService');
const buildmentClient = require('../../src/services/buildmentClient');
const taskProgressService = require('../../src/services/taskProgressService');

let ctx;

const DAYS = [
  {
    date: '2026-11-26',
    active_seconds: 1200,
    chapters_completed: [],
    chapters_worked_on: [{ id: 'ch_1', title: 'Hooks and state', module_title: 'React', active_seconds: 1200 }],
  },
  {
    date: '2026-11-28',
    active_seconds: 2880,
    chapters_completed: [{
      id: 'ch_1', title: 'Hooks and state', module_title: 'React',
      score: 8, max_score: 10, time_spent_seconds: 3600, completed_at: '2026-11-28T09:15:00.000Z',
    }],
    chapters_worked_on: [{ id: 'ch_2', title: 'Effects', module_title: 'React', active_seconds: 600 }],
  },
  {
    date: '2026-11-29',
    active_seconds: 900,
    chapters_completed: [],
    chapters_worked_on: [],
  },
];

async function courseTask() {
  const clan = await seed.createClan({ programId: ctx.program.id, createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id });
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: 'Course work' });
  const step = await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'React course' });
  const task = await models.AssignedTask.create({
    menteeId: ctx.mentee.id, mentorId: ctx.mentor.id, clanId: clan.id, roadmapTaskId: step.id,
    // Backdated: the days under test are real days on a course that has been
    // running, and the task's own start is what bounds a mentee's own log.
    status: 'in_progress', assignedAt: new Date('2026-11-20T00:00:00.000Z'),
  });
  const row = await models.CourseEnrollment.create({
    assignedTaskId: task.id, courseId: 'course_1', courseTitle: 'React', learnerEmail: ctx.mentee.email,
    lifecycle: 'ACTIVE', progressStatus: 'IN_PROGRESS', overallProgress: 40,
  });
  return { task, row };
}

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const mentee = await seed.createMentee({ email: 'ada@test.com' });
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, mentee, program };
  /*
   * The connection itself is not what this proves — the mapping is. Both are
   * stubbed so the test is about which day a sitting lands on and whose day
   * it is to rewrite, not about Edorax's credential handshake.
   */
  courseService._connection = jest.fn(async () => ({ accessKey: 'k', secretKey: 's' }));
  courseService._call = jest.fn(async (connection, run) => run(connection));
  buildmentClient.getDailyProgress = jest.fn(async () => ({
    enrollment_id: 'enr_1', course_id: 'course_1', course_title: 'React',
    learner_email: 'ada@test.com', from: '2026-11-26', to: '2026-11-29', days: DAYS,
  }));
});
afterEach(() => {
  delete buildmentClient.getDailyProgress;
  delete courseService._connection;
  delete courseService._call;
});

describe('syncing the days', () => {
  it('writes one entry per day, in the mentee\'s own words of what happened', async () => {
    const { task, row } = await courseTask();

    await courseService.syncDays(row, task);

    const entries = await models.TaskProgressEntry.findAll({
      where: { assignedTaskId: task.id }, order: [['dateKey', 'ASC']], raw: true,
    });
    expect(entries.map((e) => e.dateKey)).toEqual(['2026-11-26', '2026-11-28', '2026-11-29']);
    expect(entries.every((e) => e.source === 'edorax')).toBe(true);
    expect(entries.every((e) => e.externalRef === 'enr_1')).toBe(true);
    // Minutes, from measured seconds — not a guess.
    expect(entries.map((e) => e.minutesSpent)).toEqual([20, 48, 15]);
    // The note says what happened, naming the chapter that was finished.
    expect(entries[1].note).toMatch(/Hooks and state/);
    expect(entries[1].note).toMatch(/8\/10/);
    // A day with time and nothing finished says so rather than going blank.
    expect(entries[2].note).toMatch(/15 minutes/i);
  });

  it('is safe to run again: the same days, not duplicates', async () => {
    const { task, row } = await courseTask();

    await courseService.syncDays(row, task);
    await courseService.syncDays(row, task);

    expect(await models.TaskProgressEntry.count({ where: { assignedTaskId: task.id } })).toBe(3);
  });

  it('updates a day Edorax has since corrected', async () => {
    const { task, row } = await courseTask();
    await courseService.syncDays(row, task);

    buildmentClient.getDailyProgress = jest.fn(async () => ({
      enrollment_id: 'enr_1', days: [{ ...DAYS[2], active_seconds: 3600 }],
    }));
    await courseService.syncDays(row, task);

    const day = await models.TaskProgressEntry.findOne({ where: { assignedTaskId: task.id, dateKey: '2026-11-29' } });
    expect(day.minutesSpent).toBe(60);
  });

  it('never touches a day the mentee typed themselves', async () => {
    const { task, row } = await courseTask();
    await models.TaskProgressEntry.create({
      assignedTaskId: task.id, menteeId: ctx.mentee.id, dateKey: '2026-11-28',
      note: 'I wrote this myself', source: 'mentee',
    });

    await courseService.syncDays(row, task);

    const mine = await models.TaskProgressEntry.findOne({ where: { assignedTaskId: task.id, dateKey: '2026-11-28' } });
    expect(mine.note).toBe('I wrote this myself');
    expect(mine.source).toBe('mentee');
  });

  it('says nothing when Edorax has no days for them', async () => {
    const { task, row } = await courseTask();
    buildmentClient.getDailyProgress = jest.fn(async () => ({ enrollment_id: 'enr_1', days: [] }));

    await courseService.syncDays(row, task);

    expect(await models.TaskProgressEntry.count({ where: { assignedTaskId: task.id } })).toBe(0);
  });
});

describe('a measured day is not theirs to rewrite', () => {
  it('refuses a mentee deleting one', async () => {
    const { task, row } = await courseTask();
    await courseService.syncDays(row, task);

    await expect(taskProgressService.remove(ctx.mentee.id, task.id, '2026-11-28'))
      .rejects.toThrow(/Edorax/i);
    expect(await models.TaskProgressEntry.count({ where: { assignedTaskId: task.id } })).toBe(3);
  });

  it('refuses a mentee overwriting one by logging that day', async () => {
    const { task, row } = await courseTask();
    await courseService.syncDays(row, task);

    await expect(taskProgressService.log(ctx.mentee.id, task.id, {
      note: 'my own version', dateKey: '2026-11-28',
    })).rejects.toThrow(/Edorax/i);

    const day = await models.TaskProgressEntry.findOne({ where: { assignedTaskId: task.id, dateKey: '2026-11-28' } });
    expect(day.source).toBe('edorax');
  });
});
