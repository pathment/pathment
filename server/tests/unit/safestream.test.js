'use strict';

/** Reading SafeStream: which links count, and what a video and a series become. */

// Whatever this machine's .env points at, the links here are the public site's.
process.env.SAFESTREAM_WEB_URL = 'https://safestream-learn.vercel.app';

jest.mock('axios');
const axios = require('axios');
const safestream = require('../../src/utils/safestream');

const ID = 'a1ab3ad6-8376-4d8f-a6de-3b5ee8f96784';
const WEB = 'https://safestream-learn.vercel.app';
const segment = { id: ID, title: 'CAP theorem', channel: 'A channel', thumbnail_url: 'https://i.ytimg.com/x.jpg', duration_sec: 1374, category_name: 'Tech' };

beforeEach(() => axios.get.mockReset());

it('reads ids from SafeStream links only', () => {
  expect(safestream.extractVideoId(`${WEB}/watch/${ID}`)).toBe(ID);
  expect(safestream.extractVideoId(`${WEB}/watch/${ID.toUpperCase()}/?t=40`)).toBe(ID);
  expect(safestream.extractSeriesId(`${WEB}/videos/series/${ID}`)).toBe(ID);
  expect(safestream.extractVideoId(`${WEB}/videos/series/${ID}`)).toBeNull();
  expect(safestream.extractVideoId(`${WEB}/watch/youtube/SxdOUGdseq4`)).toBeNull();
  expect(safestream.extractVideoId(`https://safestream-learn.vercel.app.evil.example/watch/${ID}`)).toBeNull();
  expect(safestream.extractVideoId('not a link')).toBeNull();
});

it('turns a video into what a talk needs', async () => {
  axios.get.mockResolvedValue({ data: segment });
  expect(await safestream.fetchVideo(ID)).toEqual({
    url: `${WEB}/watch/${ID}`, key: `safestream:${ID}`, title: 'CAP theorem', channel: 'A channel',
    thumbnailUrl: 'https://i.ytimg.com/x.jpg', durationMins: 23, durationSec: 1374, topic: 'Tech',
  });
});

it('searches with words, and offers some of everything without', async () => {
  axios.get.mockResolvedValue({ data: Array(40).fill(segment) });
  expect(await safestream.searchVideos(' cap ')).toHaveLength(20);
  expect(axios.get.mock.calls[0]).toMatchObject([expect.stringMatching(/\/segments\/search$/), { params: { q: 'cap' } }]);
  await safestream.searchVideos('');
  expect(axios.get.mock.calls[1]).toMatchObject([expect.stringMatching(/\/segments$/), { params: { order: 'mixed' } }]);
});

it('tells a removed video from a SafeStream that is down', async () => {
  axios.get.mockRejectedValueOnce({ response: { status: 404 }, message: '404' });
  await expect(safestream.fetchVideo(ID)).rejects.toMatchObject({ statusCode: 404 });
  axios.get.mockRejectedValueOnce(new Error('timeout'));
  await expect(safestream.fetchVideo(ID)).rejects.toMatchObject({ statusCode: 503, code: 'SAFESTREAM_UNAVAILABLE' });
});
