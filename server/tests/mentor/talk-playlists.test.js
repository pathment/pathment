'use strict';

/** Playlists of talks, and one talk with each meal. */

jest.mock('../../src/utils/youtubePlaylist', () => ({
  ...jest.requireActual('../../src/utils/youtubePlaylist'), fetchPlaylist: jest.fn(),
}));

const request = require('supertest');
const app = require('../../src/index');
const { models, sequelize } = require('../../src/db');
const { fetchPlaylist } = require('../../src/utils/youtubePlaylist');
const board = require('../../src/services/scheduleBoardService');
const meals = require('../../src/services/mealTalksService');
const { mirrorPriorWork } = require('../../src/services/standingWorkMirror');
const { cleanDb, createMentor, createMentee, createAdmin, createProgram, createClan, createEnrollment, authHeader } = require('../helpers/seed');

const call = (user, method, path, body) =>
  request(app)[method](`/api${path}`).set('Authorization', authHeader(user)).send(body);
const SOURCE = 'PLC3y8-rFHvwg9D7EOSEBabuutIdKZN5V3';
const video = (n) => ({ videoId: `video00000${n}`, title: `Seerah ${n}`, channel: 'A channel', durationMins: 10 * n });

let admin, mentor, outsider, mentee, clan, topic;

// Production has this index from migration 095; a synced test database does not.
beforeAll(() => sequelize.query(`CREATE UNIQUE INDEX IF NOT EXISTS assigned_tasks_slot_occurrence_unique
  ON assigned_tasks (mentee_id, schedule_slot_id, occurrence_date) WHERE schedule_slot_id IS NOT NULL`));

beforeEach(async () => {
  await cleanDb();
  admin = await createAdmin({ email: 'admin@test.com' });
  mentor = await createMentor({ email: 'mentor@test.com' });
  outsider = await createMentor({ email: 'other@test.com' });
  mentee = await createMentee({ email: 'mentee@test.com' });
  const program = await createProgram({ createdBy: admin.id });
  clan = await createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [mentee] });
  await createClan({ programId: program.id, createdBy: admin.id, leadMentor: outsider });
  await createEnrollment({ menteeId: mentee.id, programId: program.id, status: 'active' });
  topic = (await call(admin, 'post', '/talks/categories', { name: 'Quran' })).body.data.category;
  fetchPlaylist.mockResolvedValue({ id: SOURCE, title: 'Seerah Series', description: 'All of it', channel: 'A channel', videos: [1, 2, 3, 4].map(video), truncated: false });
});

const importSeerah = async (user = mentor) => {
  const res = await call(user, 'post', '/talk-playlists/youtube', { url: `https://www.youtube.com/playlist?list=${SOURCE}`, categoryId: topic.id });
  expect(res.status).toBe(201);
  return res.body.data.playlist;
};
const setMeals = (user, list, menteeIds = [mentee.id]) => call(user, 'put', '/schedules/talk-meals', { menteeIds, clanId: clan.id, meals: list });
const threeMeals = (playlistId) => ['breakfast', 'lunch', 'dinner'].map((meal) => ({ meal, playlistId }));
const talksNow = () => models.AssignedTask.findAll({
  where: { menteeId: mentee.id }, include: [{ model: models.RoadmapTask, as: 'roadmapTask' }], order: [['createdAt', 'ASC'], ['id', 'ASC']],
});
const titles = async () => (await talksNow()).filter((t) => t.status !== 'cancelled').map((t) => t.roadmapTask.title).sort();

describe('playlists', () => {
  it('brings in a YouTube playlist in order, once, and reuses a talk the library already has', async () => {
    const had = await models.Talk.create({ title: 'Mine', url: 'https://youtu.be/video000002', urlKey: 'https://youtu.be/video000002' });
    const playlist = await importSeerah();
    expect(playlist.title).toBe('Seerah Series');
    expect(playlist.talks.map((t) => t.title)).toEqual(['Seerah 1', 'Mine', 'Seerah 3', 'Seerah 4']);
    expect(playlist.talks[1].id).toBe(had.id);
    expect(await models.Talk.count()).toBe(4);
    const again = await call(mentor, 'post', '/talk-playlists/youtube', { url: `https://www.youtube.com/playlist?list=${SOURCE}`, categoryId: topic.id });
    expect(again.status).toBe(409);
  });

  it('adds only what is new on an update from YouTube, and keeps a changed order', async () => {
    const playlist = await importSeerah();
    const order = playlist.talks.map((t) => t.id).reverse();
    await call(mentor, 'patch', `/talk-playlists/${playlist.id}`, { talkIds: order });
    fetchPlaylist.mockResolvedValue({ id: SOURCE, title: 'Seerah Series', videos: [1, 2, 3, 4, 5].map(video) });
    const res = await call(mentor, 'post', `/talk-playlists/${playlist.id}/sync`);
    expect(res.body.data.added).toBe(1);
    expect(res.body.data.playlist.talks.map((t) => t.title)).toEqual(['Seerah 4', 'Seerah 3', 'Seerah 2', 'Seerah 1', 'Seerah 5']);
  });

  it('is read by everyone, added by mentors and admins, and changed by its maker or an admin', async () => {
    const playlist = await importSeerah();
    expect((await call(mentee, 'get', `/talk-playlists/${playlist.id}`)).status).toBe(200);
    expect((await call(mentee, 'post', '/talk-playlists', { title: 'X', categoryId: topic.id })).status).toBe(403);
    expect((await call(outsider, 'patch', `/talk-playlists/${playlist.id}`, { title: 'X' })).status).toBe(403);
    expect((await call(admin, 'patch', `/talk-playlists/${playlist.id}`, { title: 'Seerah' })).status).toBe(200);
  });

  it('treats every form of a YouTube link as the same talk', async () => {
    await importSeerah();
    const res = await call(mentor, 'post', '/talks', { title: 'Again', url: 'https://youtu.be/video000001?t=30', categoryIds: [topic.id] });
    expect(res.status).toBe(409);
  });
});

describe('one talk with each meal', () => {
  it('gives the next three talks of one series, one per meal, and only once', async () => {
    const playlist = await importSeerah();
    const res = await setMeals(mentor, threeMeals(playlist.id));
    expect(res.body.data.saved).toBe(1);
    expect(await titles()).toEqual(['Seerah 1', 'Seerah 2', 'Seerah 3']);
    await Promise.all([meals.giveToday(mentee.id, clan.id), meals.giveToday(mentee.id, clan.id)]);
    expect(await titles()).toHaveLength(3);

    const day = await board.board(mentee.id, { clanId: clan.id }, mentee);
    expect(day.slots.map((s) => [s.label, s.items.map((i) => i.talks[0].title)])).toEqual([
      ['Breakfast', ['Seerah 1']], ['Lunch', ['Seerah 2']], ['Dinner', ['Seerah 3']],
    ]);
    expect(day.slots[0].items[0]).toMatchObject({ kind: 'personal', mealTalk: true, dueDate: null });
  });

  it('finishes on a tick, waits for an unfinished talk, and carries on the next day', async () => {
    const playlist = await importSeerah();
    await setMeals(mentor, [{ meal: 'breakfast', playlistId: playlist.id }]);
    const [first] = await talksNow();
    // Yesterday's, still unfinished: today brings nothing more.
    await first.update({ mealDate: '2026-01-01' });
    expect(await meals.giveToday(mentee.id, clan.id)).toBe(0);
    // Finishing it brings today's straight away, and only one.
    await board.completeItem(first.id, mentee, true, clan.id);
    expect(await titles()).toEqual(['Seerah 1', 'Seerah 2']);
    const second = (await talksNow()).find((t) => t.status === 'assigned');
    await board.completeItem(second.id, mentee, true, clan.id);
    expect(await titles()).toHaveLength(2);

    const status = await call(mentor, 'post', '/schedules/talk-meals/status', { menteeIds: [mentee.id], clanId: clan.id });
    expect(status.body.data.mentees[mentee.id]).toEqual([expect.objectContaining({ meal: 'breakfast', watched: 2, total: 4 })]);
    const seen = await call(mentee, 'get', `/talk-playlists/${playlist.id}`);
    expect(seen.body.data.playlist.watchedCount).toBe(2);
  });

  it('swaps the unfinished talk when the series changes, and clears the meal when stopped', async () => {
    const playlist = await importSeerah();
    const talk = await models.Talk.create({ title: 'Quran 1', url: 'https://vimeo.com/1', urlKey: 'https://vimeo.com/1' });
    const other = (await call(mentor, 'post', '/talk-playlists', { title: 'Get to Know Quran', categoryId: topic.id, talkIds: [talk.id] })).body.data.playlist;
    await setMeals(mentor, [{ meal: 'lunch', playlistId: playlist.id }]);
    await setMeals(mentor, [{ meal: 'lunch', playlistId: other.id }]);
    expect(await titles()).toEqual(['Quran 1']);
    // Back again the same day: the talk that was taken away returns, not the one after.
    await setMeals(mentor, [{ meal: 'lunch', playlistId: playlist.id }]);
    expect(await titles()).toEqual(['Seerah 1']);
    await setMeals(mentor, [{ meal: 'lunch', playlistId: other.id }]);
    expect((await call(mentor, 'delete', `/talk-playlists/${other.id}`)).status).toBe(409);
    await setMeals(mentor, [{ meal: 'lunch', playlistId: null }]);
    expect(await titles()).toEqual([]);
    expect((await models.MenteeSchedule.findOne({ where: { menteeId: mentee.id } })).schedule).toEqual([]);
    expect((await call(mentor, 'delete', `/talk-playlists/${other.id}`)).status).toBe(200);
  });

  it('lets a talk move into another meal’s block', async () => {
    const playlist = await importSeerah();
    await setMeals(mentor, threeMeals(playlist.id));
    const day = await board.board(mentee.id, { clanId: clan.id }, mentee);
    await board.moveItem(day.slots[1].items[0].id, day.slots[2].id, mentee, clan.id);
    const after = await board.board(mentee.id, { clanId: clan.id }, mentee);
    expect(after.slots.map((s) => s.items.length)).toEqual([1, 0, 2]);
    expect(await meals.giveToday(mentee.id, clan.id)).toBe(0);
  });

  it('leaves meal talks behind on a clan move, and brings the rest of their work', async () => {
    const playlist = await importSeerah();
    await setMeals(mentor, threeMeals(playlist.id));
    const [talk] = await talksNow();
    await models.AssignedTask.create({
      menteeId: mentee.id, clanId: clan.id, enrollmentId: talk.enrollmentId, mentorId: mentor.id,
      roadmapTaskId: talk.roadmapTaskId, titleOverride: 'Essay', status: 'assigned',
    });
    const next = await createClan({ programId: clan.programId, createdBy: admin.id, leadMentor: outsider, mentees: [mentee] });
    await mirrorPriorWork(sequelize, { menteeId: mentee.id, clanId: next.id });
    const moved = await models.AssignedTask.findAll({ where: { menteeId: mentee.id, clanId: next.id } });
    expect(moved.map((t) => t.titleOverride)).toEqual(['Essay']);
  });

  it('refuses a mentor of another clan, and a mentee', async () => {
    const playlist = await importSeerah();
    const res = await setMeals(outsider, threeMeals(playlist.id));
    expect(res.body.data).toMatchObject({ saved: 0 });
    expect((await setMeals(mentee, threeMeals(playlist.id))).status).toBe(403);
    expect(await titles()).toEqual([]);
    expect((await call(outsider, 'post', '/schedules/talk-meals/status', { menteeIds: [mentee.id], clanId: clan.id })).body.data.mentees).toEqual({});
  });

  it('does not let a meal talk reach the mentor for review', async () => {
    const playlist = await importSeerah();
    await setMeals(mentor, [{ meal: 'dinner', playlistId: playlist.id }]);
    expect((await talksNow())[0]).toMatchObject({ selfAssigned: true, isOptional: true, dueDate: null, mentorId: mentor.id });
  });
});
