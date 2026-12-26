'use strict';

/** Which seconds of a video count as watched. */

const { mergeSpans, limitSpans, secondsIn, isWatched } = require('../../src/utils/watchSpans');

it('joins what was played, counts a repeat once, and leaves out what was skipped', () => {
  const played = mergeSpans([[0, 60]], [[30, 90], [90.4, 100], [300, 330]], 600);
  expect(played).toEqual([[0, 100], [300, 330]]);
  expect(secondsIn(played)).toBe(130);
});

it('keeps to the length of the video, and ignores nonsense', () => {
  expect(mergeSpans([], [[-5, 10], [590, 9999], [50, 20], ['a', 3], null, [1]], 600)).toEqual([[0, 10], [590, 600]]);
});

it('takes no more than the time that has passed allows', () => {
  expect(limitSpans([[0, 40], [100, 200]], 60)).toEqual([[0, 40], [100, 120]]);
  expect(limitSpans('nope', 60)).toEqual([]);
});

it('is watched at nine tenths', () => {
  expect(isWatched(539, 600)).toBe(false);
  expect(isWatched(540, 600)).toBe(true);
  expect(isWatched(0, 0)).toBe(false);
});
