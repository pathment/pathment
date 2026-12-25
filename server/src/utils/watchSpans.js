/**
 * Which seconds of a video somebody has played, as [from, to] pairs.
 * Playing the same minute twice counts once, and a skipped minute not at all.
 */
const JOIN_SEC = 1; // pairs this close are one: a pause leaves a hair between them
const DONE_SHARE = 0.9; // credits and a last few seconds are not worth holding a task open for
const MAX_SPANS = 200;

const isPair = (span) => Array.isArray(span) && Number.isFinite(span[0]) && Number.isFinite(span[1]);
const round = (n) => Math.round(n * 10) / 10;

const secondsIn = (spans) => round(spans.reduce((sum, [from, to]) => sum + to - from, 0));

/** The played pairs, in order and joined, with new ones added. */
function mergeSpans(played, added, durationSec) {
  const sorted = [...played, ...added]
    .filter(isPair)
    .map(([from, to]) => [Math.max(0, from), Math.min(durationSec, to)])
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + JOIN_SEC) last[1] = Math.max(last[1], round(to));
    else out.push([round(from), round(to)]);
  }
  return out;
}

/** The first `seconds` of these pairs: nobody plays more than the time that has passed allows. */
function limitSpans(spans, seconds) {
  const out = [];
  let left = seconds;
  for (const [from, to] of (Array.isArray(spans) ? spans : []).filter(isPair).slice(0, MAX_SPANS)) {
    if (left <= 0) break;
    if (to <= from) continue;
    const end = Math.min(to, from + left);
    out.push([from, end]);
    left -= end - from;
  }
  return out;
}

const isWatched = (watchedSec, durationSec) => durationSec > 0 && watchedSec >= durationSec * DONE_SHARE;

module.exports = { mergeSpans, limitSpans, secondsIn, isWatched };
