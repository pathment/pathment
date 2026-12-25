const axios = require('axios');
const AppError = require('./errors/AppError');
const { NotFoundError } = require('./errors/errorTypes');
const logger = require('./logger');

/**
 * Reading SafeStream, the reviewed video library talks come from.
 *
 * Its catalogue is public, so no key is needed. A video there is a "segment":
 * a whole YouTube video, or only the part of one worth watching. The talk links
 * to SafeStream's page for it, and SafeStream's own player keeps to that part.
 */
const API_URL = (process.env.SAFESTREAM_API_URL || 'https://safestream-api.vercel.app').replace(/\/+$/, '');
const WEB_URL = (process.env.SAFESTREAM_WEB_URL || 'https://safestream-learn.vercel.app').replace(/\/+$/, '');
const TIMEOUT_MS = 9000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const VIDEO_PATH = new RegExp(`^/watch/(${UUID})/?$`, 'i');
const SERIES_PATH = new RegExp(`^/videos/series/(${UUID})/?$`, 'i');

/** The id in a link to SafeStream. Only the id is used to build what we fetch. */
function idFrom(rawUrl, path) {
  let url;
  try { url = new URL(String(rawUrl || '').trim()); } catch { return null; }
  if (url.origin !== new URL(WEB_URL).origin) return null;
  return url.pathname.match(path)?.[1].toLowerCase() || null;
}
const extractVideoId = (rawUrl) => idFrom(rawUrl, VIDEO_PATH);
const extractSeriesId = (rawUrl) => idFrom(rawUrl, SERIES_PATH);

const videoUrl = (id) => `${WEB_URL}/watch/${id}`;
const videoKey = (id) => `safestream:${id}`;
const toMinutes = (seconds) => (seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null);

async function read(path, params) {
  try {
    return (await axios.get(`${API_URL}${path}`, { params, timeout: TIMEOUT_MS })).data;
  } catch (error) {
    if (error.response?.status === 404) throw new NotFoundError('That is no longer on SafeStream');
    logger.warn(`[safestream] ${path} could not be read: ${error.message}`);
    throw new AppError('SafeStream did not answer. Try again in a moment', 503, 'SAFESTREAM_UNAVAILABLE');
  }
}

const toVideo = (segment) => ({
  url: videoUrl(segment.id),
  key: videoKey(segment.id),
  title: segment.title,
  channel: segment.channel || null,
  thumbnailUrl: segment.thumbnail_url || null,
  durationMins: toMinutes(segment.duration_sec),
  durationSec: Math.round(segment.duration_sec) || null,
  topic: segment.category_name || null,
});

const toSeries = (series) => ({
  url: `${WEB_URL}/videos/series/${series.id}`,
  key: `safestream:${series.id}`,
  title: series.title,
  description: series.description || null,
  channel: series.channel || null,
  thumbnailUrl: series.thumbnail_url || null,
  topic: series.category_name || null,
  talkCount: series.item_count,
  totalMins: Math.round((series.total_duration_sec || 0) / 60),
});

/** Videos matching the words, best first; with no words, some from every topic. */
async function searchVideos(search, limit = 20) {
  const q = String(search || '').trim().slice(0, 200);
  const rows = q ? await read('/segments/search', { q }) : await read('/segments', { limit, order: 'mixed' });
  return rows.slice(0, limit).map(toVideo);
}

async function searchSeries(search) {
  const q = String(search || '').trim().slice(0, 200);
  return (await read('/series', q ? { q } : undefined)).filter((s) => s.item_count > 0).map(toSeries);
}

const fetchVideo = async (id) => toVideo(await read(`/segments/${id}`));

async function fetchSeries(id) {
  const series = await read(`/series/${id}`);
  return { ...toSeries(series), videos: series.segments.map(toVideo) };
}

module.exports = { extractVideoId, extractSeriesId, videoUrl, videoKey, searchVideos, searchSeries, fetchVideo, fetchSeries };
