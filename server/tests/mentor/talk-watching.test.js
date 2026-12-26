'use strict';

/** Watching a talk fills the task's log, and finishing it sends the task to the mentor. */

process.env.SAFESTREAM_WEB_URL = 'https://safestream-learn.vercel.app';
jest.mock('axios');
const axios = require('axios');
const request = require('supertest');
const app = require('../../src/index');
const { models, sequelize } = require('../../src/db');
const { cleanDb, createMentor, createMentee, createAdmin, createProgram, createClan, createEnrollment, authHeader } = require('../helpers/seed');

const uuid = (n) => `a1ab3ad6-8376-4d8f-a6de-00000000000${n}`;
const LENGTH = 100;
let mentor, mentee, other, clan;
const call = (user, method, path, body) => request(app)[method](`/api${path}`).set('Authorization', authHeader(user)).send(body);

beforeEach(async () => {
  await cleanDb();
  const admin = await createAdmin({ email: 'admin@test.com' });
  mentor = await createMentor({ email: 'mentor@test.com' });
  mentee = await createMentee({ email: 'mentee@test.com' });
  other = await createMentee({ email: 'other@test.com' });
  const program = await createProgram({ createdBy: admin.id });
  clan = await createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [mentee, other] });
  await createEnrollment({ menteeId: mentee.id, programId: program.id, status: 'active' });
  axios.get.mockImplementation(async (url) => ({ data: { id: url.split('/').pop(), title: 'T', duration_sec: LENGTH } }));
});

const talk = (n, url = `https://safestream-learn.vercel.app/watch/${uuid(n)}`) =>
  models.Talk.create({ title: `Talk ${n}`, url, urlKey: url });
const give = async (talks, extra = {}) => {
  const step = await models.RoadmapTask.create({ title: 'Watch', description: 'Watch it', deliverable: 'Nothing', type: 'talk', difficulty: 'easy', taskOrder: 0, isCustomTask: true, talkIds: talks.map((t) => t.id) });
  return models.AssignedTask.create({
    menteeId: mentee.id, mentorId: mentor.id, clanId: clan.id, roadmapTaskId: step.id, isCustomTask: true,
    status: 'assigned', assignedAt: new Date(), talkIds: talks.map((t) => t.id), ...extra,
  });
};
const watch = async (t, spans, user = mentee) => {
  const res = await call(user, 'post', `/talks/${t.id}/watch`, { spans });
  expect(res.status).toBe(200);
  return res.body.data.tasks;
};
/** As if that long had passed since the last report. */
const later = (seconds) => sequelize.query(`UPDATE talk_watches SET updated_at = updated_at - interval '${seconds} seconds'`);
const progress = async (task) => (await call(mentor, 'get', `/mentor/tasks/${task.id}/progress`)).body.data;

it('logs the day for the mentor while the talk plays', async () => {
  const one = await talk(1);
  const task = await give([one]);
  expect(await watch(one, [[0, 40]])).toEqual([{ taskId: task.id, watchedMins: 1, totalMins: 2, done: false, handedIn: false }]);

  const seen = await progress(task);
  expect(seen.watch).toEqual([expect.objectContaining({ title: 'Talk 1', percent: 40, done: false })]);
  expect(seen.days.find((d) => d.isToday).entry).toMatchObject({ source: 'safestream', minutesSpent: 1, note: 'Watched 1 of 2 min of “Talk 1”' });
  expect((await task.reload()).status).toBe('in_progress');
});

it('sends the task to the mentor when its last talk is finished, once, and leaves the approval to them', async () => {
  const [one, two] = [await talk(1), await talk(2)];
  const task = await give([one, two]);
  await watch(one, [[0, 50]]);
  await later(60);
  expect((await watch(one, [[50, 95]]))[0]).toMatchObject({ done: true, handedIn: false });
  await watch(two, [[0, 50]]);
  await later(60);
  const reports = await Promise.all([watch(two, [[50, 100]]), watch(two, [[50, 100]])]);
  expect(reports.flat().filter((r) => r.handedIn)).toHaveLength(1);

  await task.reload();
  expect(task.status).toBe('submitted');
  const submissions = await models.TaskSubmission.findAll({ where: { assignedTaskId: task.id } });
  expect(submissions).toHaveLength(1);
  expect(submissions[0].submissionText).toContain('Watched “Talk 1” (2 min)');
  // Handed over: watching again changes nothing.
  expect(await watch(two, [[0, 50]])).toEqual([]);
});

it('does not count skipping to the end, or more than the time that has passed', async () => {
  const one = await talk(1);
  const task = await give([one]);
  await watch(one, [[0, 5], [95, 100]]);
  expect((await watch(one, [[0, 100]]))[0].done).toBe(false);
  expect((await task.reload()).status).not.toBe('submitted');
});

it('leaves a talk it cannot measure, and work sent back by the mentor, to the mentee', async () => {
  const [one, youtube] = [await talk(1), await talk(2, 'https://www.youtube.com/watch?v=SxdOUGdseq4')];
  const mixed = await give([one, youtube]);
  await watch(one, [[0, 60]]);
  await later(60);
  expect((await watch(one, [[60, 100]]))[0]).toMatchObject({ done: true, handedIn: false });
  expect((await mixed.reload()).status).toBe('in_progress');
  expect(await watch(youtube, [[0, 60]])).toEqual([]);

  const two = await talk(3);
  const returned = await give([two], { status: 'revision_needed', currentSubmissionVersion: 1 });
  await watch(two, [[0, 60]]);
  await later(60);
  expect((await watch(two, [[60, 100]]))[0]).toMatchObject({ done: true, handedIn: false });
  expect((await returned.reload()).status).toBe('revision_needed');
});

it('ticks off a talk that has no review', async () => {
  const one = await talk(1);
  const task = await give([one], { selfAssigned: true });
  await watch(one, [[0, 60]]);
  await later(60);
  expect((await watch(one, [[60, 100]]))[0].handedIn).toBe(true);
  expect((await task.reload()).status).toBe('completed');
  expect(await models.TaskSubmission.count()).toBe(0);
});

it('lets the mentee write about the day, and does not write over them', async () => {
  const one = await talk(1);
  const task = await give([one]);
  await watch(one, [[0, 40]]);
  await call(mentee, 'post', `/mentee/tasks/${task.id}/progress`, { note: 'The part on trust was new to me' });
  await later(60);
  await watch(one, [[40, 60]]);
  const seen = await progress(task);
  expect(seen.days.find((d) => d.isToday).entry).toMatchObject({ source: 'mentee', note: 'The part on trust was new to me' });
  expect(seen.watch[0].percent).toBe(60);
});

it('only touches the watcher’s own tasks', async () => {
  const one = await talk(1);
  await give([one]);
  expect(await watch(one, [[0, 40]], other)).toEqual([]);
  expect(await models.TalkWatch.count()).toBe(0);
});
