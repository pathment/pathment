'use strict';

/** Reading a YouTube playlist: which links count, and both shapes YouTube serves. */

const { extractPlaylistId, clockToMinutes, parsePage, parseInitialData } = require('../../src/utils/youtubePlaylist');

const ID = 'PLC3y8-rFHvwg9D7EOSEBabuutIdKZN5V3';

it('reads the playlist id from YouTube links only', () => {
  expect(extractPlaylistId(`https://www.youtube.com/playlist?list=${ID}`)).toBe(ID);
  expect(extractPlaylistId(`https://youtu.be/H6QAY_VqvUc?list=${ID}`)).toBe(ID);
  expect(extractPlaylistId(`https://evil.example/playlist?list=${ID}`)).toBeNull();
  expect(extractPlaylistId(`https://youtube.com.evil.example/playlist?list=${ID}`)).toBeNull();
  expect(extractPlaylistId('https://www.youtube.com/watch?v=H6QAY_VqvUc')).toBeNull();
  // Watch later, and a mix: they belong to one viewer.
  expect(extractPlaylistId('https://www.youtube.com/playlist?list=WL')).toBeNull();
  expect(extractPlaylistId('https://www.youtube.com/watch?v=H6QAY_VqvUc&list=RDH6QAY_VqvUc')).toBeNull();
  expect(extractPlaylistId('not a link')).toBeNull();
});

it('turns a clock into whole minutes', () => {
  expect(clockToMinutes('4:39')).toBe(5);
  expect(clockToMinutes('1:02:03')).toBe(62);
  expect(clockToMinutes('0:10')).toBe(1);
  expect(clockToMinutes('LIVE')).toBeNull();
});

const lockup = (id, title, clock) => ({
  lockupViewModel: {
    contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: clock } }] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'A channel' } }] }] } } } },
  },
});

it('reads the current page shape in order, skips removed videos and finds the next page', () => {
  const { videos, next } = parsePage({ contents: [
    lockup('aaaaaaaaaaa', 'One', '10:00'), lockup('bbbbbbbbbbb', '[Private video]', ''), lockup('ccccccccccc', 'Two', '1:00:00'),
    { continuationItemViewModel: { continuationCommand: { innertubeCommand: { continuationCommand: { token: 'NEXT' } } } } },
  ] });
  expect(videos).toEqual([
    { videoId: 'aaaaaaaaaaa', title: 'One', channel: 'A channel', durationMins: 10 },
    { videoId: 'ccccccccccc', title: 'Two', channel: 'A channel', durationMins: 60 },
  ]);
  expect(next).toBe('NEXT');
});

it('reads the older page shape', () => {
  const { videos, next } = parsePage([{ playlistVideoRenderer: {
    videoId: 'aaaaaaaaaaa', title: { runs: [{ text: 'One' }] }, shortBylineText: { runs: [{ text: 'A channel' }] }, lengthSeconds: '600', isPlayable: true,
  } }, { playlistVideoRenderer: { videoId: 'bbbbbbbbbbb', title: { simpleText: 'Gone' }, isPlayable: false } }]);
  expect(videos).toEqual([{ videoId: 'aaaaaaaaaaa', title: 'One', channel: 'A channel', durationMins: 10 }]);
  expect(next).toBeNull();
});

it('finds the data in the page, and says so when there is none', () => {
  expect(parseInitialData('<script>var ytInitialData = {"a":{"b":"};"}};</script>')).toEqual({ a: { b: '};' } });
  expect(parseInitialData('<html></html>')).toBeNull();
});
