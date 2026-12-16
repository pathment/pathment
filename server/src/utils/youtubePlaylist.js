const axios = require('axios');

/**
 * Reading a public YouTube playlist: its name and its videos, in order.
 *
 * No API key is needed. The playlist page ships its data as JSON to its own
 * client (`ytInitialData`), a hundred videos at a time, and the rest comes from
 * the same endpoint the page itself calls when somebody scrolls.
 *
 * Two shapes are read. YouTube moved playlists from `playlistVideoRenderer` to
 * `lockupViewModel`, and still serves the older one to some visitors.
 */
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

/** More than this is a channel, not a series, and would hold the request open. */
const MAX_VIDEOS = 500;
const TIMEOUT_MS = 9000;
const CACHE_MS = 5 * 60_000;
const cache = new Map();

/**
 * The playlist a link points at, or null.
 *
 * Only the id is ever used to build the address we fetch, so a pasted link can
 * never send the server anywhere except YouTube. Mixes (RD…) and the private
 * lists (Watch later, Liked) belong to one viewer and cannot be read.
 */
function extractPlaylistId(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const id = url.searchParams.get('list');
  if (!id || !/^[A-Za-z0-9_-]{12,64}$/.test(id) || id.startsWith('RD')) return null;
  return id;
}

/** Visit every object in document order, so videos come out in playlist order. */
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (!Array.isArray(node)) visit(node);
  for (const value of Object.values(node)) walk(value, visit);
}

/** "1:02:03" or "4:39" as whole minutes, never 0. */
function clockToMinutes(text) {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(String(text || '').trim())) return null;
  const seconds = text.trim().split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null;
}

const runsText = (value) => value?.simpleText || (value?.runs || []).map((r) => r.text).join('') || null;

function fromLockup(lockup) {
  if (lockup.contentType && lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const meta = lockup.metadata?.lockupMetadataViewModel;
  let durationMins = null;
  walk(lockup.contentImage, (o) => {
    if (durationMins === null && o.thumbnailBadgeViewModel) durationMins = clockToMinutes(o.thumbnailBadgeViewModel.text);
  });
  const row = meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0];
  return {
    videoId: lockup.contentId,
    title: meta?.title?.content || null,
    channel: row?.metadataParts?.[0]?.text?.content || null,
    durationMins,
  };
}

function fromRenderer(video) {
  if (video.isPlayable === false) return null;
  const seconds = Number(video.lengthSeconds);
  return {
    videoId: video.videoId,
    title: runsText(video.title),
    channel: runsText(video.shortBylineText),
    durationMins: seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null,
  };
}

/** The videos in one page of data, and the token for the next page. */
function parsePage(data) {
  const videos = [];
  let next = null;
  walk(data, (o) => {
    const video = o.lockupViewModel ? fromLockup(o.lockupViewModel)
      : o.playlistVideoRenderer ? fromRenderer(o.playlistVideoRenderer) : null;
    // A removed video stays in the list with only a placeholder for a title.
    if (video && /^[A-Za-z0-9_-]{11}$/.test(video.videoId || '') && video.title
      && !/^\[(private|deleted) video\]$/i.test(video.title)) videos.push(video);
    const more = o.continuationItemViewModel || o.continuationItemRenderer;
    if (more && !next) walk(more, (c) => { if (!next && c.continuationCommand?.token) next = c.continuationCommand.token; });
  });
  return { videos, next };
}

function parseInitialData(html) {
  const match = String(html).match(/ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

/**
 * { id, title, description, channel, videos: [{ videoId, title, channel, durationMins }] },
 * or null when YouTube shows us no such public playlist.
 */
async function fetchPlaylist(playlistId) {
  const hit = cache.get(playlistId);
  if (hit && hit.until > Date.now()) return hit.value;

  const page = await axios.get('https://www.youtube.com/playlist', {
    params: { list: playlistId, hl: 'en' }, headers: HEADERS, timeout: TIMEOUT_MS,
  });
  const html = String(page.data || '');
  const data = parseInitialData(html);
  if (!data) return null;

  let meta = null;
  walk(data, (o) => { if (!meta && o.playlistMetadataRenderer) meta = o.playlistMetadataRenderer; });
  let { videos, next } = parsePage(data);

  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];
  while (next && clientVersion && videos.length < MAX_VIDEOS) {
    try {
      const more = await axios.post('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
        context: { client: { clientName: 'WEB', clientVersion, hl: 'en' } }, continuation: next,
      }, { headers: HEADERS, timeout: TIMEOUT_MS });
      const parsed = parsePage(more.data);
      if (!parsed.videos.length) { next = null; break; }
      videos = videos.concat(parsed.videos);
      next = parsed.next;
    } catch {
      // Half a series saved as if it were all of it is worse than trying again.
      return null;
    }
  }

  const seen = new Set();
  const unique = videos.filter((v) => !seen.has(v.videoId) && seen.add(v.videoId)).slice(0, MAX_VIDEOS);
  if (!unique.length) return null;

  const value = {
    id: playlistId,
    title: meta?.title || null,
    description: meta?.description || null,
    channel: unique[0].channel,
    videos: unique,
    truncated: Boolean(next),
  };
  for (const [key, entry] of cache) if (entry.until <= Date.now()) cache.delete(key);
  cache.set(playlistId, { value, until: Date.now() + CACHE_MS });
  return value;
}

module.exports = { MAX_VIDEOS, extractPlaylistId, clockToMinutes, parsePage, parseInitialData, fetchPlaylist };
