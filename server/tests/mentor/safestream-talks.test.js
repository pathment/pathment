'use strict';

/** Talks from SafeStream: found, added once, and brought in as a whole series. */

// Whatever this machine's .env points at, the links here are the public site's.
process.env.SAFESTREAM_WEB_URL = 'https://safestream-learn.vercel.app';

jest.mock('axios');
const axios = require('axios');
const request = require('supertest');
const app = require('../../src/index');
const { models } = require('../../src/db');
const { cleanDb, createMentor, createMentee, createAdmin, createProgram, createClan, authHeader } = require('../helpers/seed');

const WEB = 'https://safestream-learn.vercel.app';
const id = (n) => `a1ab3ad6-8376-4d8f-a6de-00000000000${n}`;
const SERIES = id(9);
const segment = (n) => ({ id: id(n), title: `Seerah ${n}`, channel: 'A channel', thumbnail_url: null, duration_sec: 600, category_name: 'Deen' });
const series = (...numbers) => ({
  id: SERIES, title: 'Seerah Series', description: 'All of it', channel: 'A channel', category_name: 'Deen',
  item_count: numbers.length, total_duration_sec: 600 * numbers.length, segments: numbers.map(segment),
});

let mentor, mentee, topic, onSafestream;
const call = (user, method, path, body) =>
  request(app)[method](`/api${path}`).set('Authorization', authHeader(user)).send(body);

beforeEach(async () => {
  await cleanDb();
  const admin = await createAdmin({ email: 'admin@test.com' });
  mentor = await createMentor({ email: 'mentor@test.com' });
  mentee = await createMentee({ email: 'mentee@test.com' });
  const program = await createProgram({ createdBy: admin.id });
  await createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [mentee] });
  topic = (await call(admin, 'post', '/talks/categories', { name: 'Deen' })).body.data.category;

  onSafestream = series(1, 2, 3);
  axios.get.mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    if (path === '/segments' || path === '/segments/search') return { data: onSafestream.segments };
    if (path === '/series') return { data: [onSafestream, { ...onSafestream, id: id(8), item_count: 0 }] };
    if (path === `/series/${SERIES}`) return { data: onSafestream };
    const found = onSafestream.segments.find((s) => path === `/segments/${s.id}`);
    if (found) return { data: found };
    throw Object.assign(new Error('404'), { response: { status: 404 } });
  });
});

const importSeries = () => call(mentor, 'post', '/talk-playlists/import', { url: `${WEB}/videos/series/${SERIES}`, categoryId: topic.id });

it('adds a video from its link, fills in its details, and keeps it once', async () => {
  const added = await call(mentor, 'post', '/talks', { url: `${WEB}/watch/${id(1)}`, categoryIds: [topic.id] });
  expect(added.status).toBe(201);
  expect(added.body.data.talk).toMatchObject({ title: 'Seerah 1', speaker: 'A channel', durationMins: 10, url: `${WEB}/watch/${id(1)}` });

  expect((await call(mentor, 'post', '/talks', { url: `${WEB}/watch/${id(1)}?t=30`, categoryIds: [topic.id] })).status).toBe(409);
  expect((await call(mentor, 'post', '/talks', { url: `${WEB}/watch/${id(2)}`, categoryIds: [topic.id] })).status).toBe(201);
});

it('marks the search results that the library already has', async () => {
  const { talk } = (await call(mentor, 'post', '/talks', { url: `${WEB}/watch/${id(2)}`, categoryIds: [topic.id] })).body.data;
  const { videos } = (await call(mentor, 'get', '/talks/safestream?search=seerah')).body.data;
  expect(videos.map((v) => v.talk?.id || null)).toEqual([null, talk.id, null]);
});

it('brings in a series in order, reuses talks, and finds it again afterwards', async () => {
  await call(mentor, 'post', '/talks', { title: 'Mine', url: `${WEB}/watch/${id(2)}`, categoryIds: [topic.id] });
  const res = await importSeries();
  expect(res.status).toBe(201);
  expect(res.body.data.playlist.talks.map((t) => t.title)).toEqual(['Seerah 1', 'Mine', 'Seerah 3']);
  expect((await importSeries()).status).toBe(409);

  const list = (await call(mentor, 'get', '/talk-playlists/safestream')).body.data.series;
  expect(list).toHaveLength(1); // the empty one is left out
  expect(list[0].existingPlaylist.id).toBe(res.body.data.playlist.id);
});

it('adds what the series has gained since', async () => {
  const { playlist } = (await importSeries()).body.data;
  onSafestream = series(1, 2, 3, 4);
  const res = await call(mentor, 'post', `/talk-playlists/${playlist.id}/sync`);
  expect(res.body.data.added).toBe(1);
  expect(res.body.data.playlist.talks.at(-1).title).toBe('Seerah 4');
  expect(await models.Talk.count()).toBe(4);
});

it('is for mentors and admins, and says so when SafeStream is down', async () => {
  expect((await call(mentee, 'get', '/talks/safestream')).status).toBe(403);
  expect((await call(mentee, 'get', '/talk-playlists/safestream')).status).toBe(403);
  axios.get.mockRejectedValue(new Error('timeout'));
  const res = await call(mentor, 'get', '/talks/safestream');
  expect(res.status).toBe(503);
  expect(JSON.stringify(res.body)).toContain('SafeStream did not answer');
});
