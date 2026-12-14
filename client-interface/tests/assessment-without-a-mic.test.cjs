const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * An applicant on a device with no microphone or camera, or on a slow
 * connection, can still take their assessment.
 *
 *   - camera and mic are asked for one at a time, and a failure says which
 *     device and what to do (blocked, missing, busy) instead of "access is
 *     needed";
 *   - a recorded question can be typed instead where the question allows it
 *     (the default), and that counts as answered;
 *   - a big recording goes up in pieces, each retried on its own, so a drop
 *     near the end doesn't restart it from zero;
 *   - time running out while offline waits for the connection instead of
 *     hammering a submit every second.
 */
function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const recorded = load(path.join(root, 'lib/assessments/recorded.ts'));
const devices = load(path.join(root, 'lib/proctoring/devices.ts'));
const upload = load(path.join(root, 'lib/proctoring/videoUpload.ts'));
const RUNNER = 'components/apply/AssessmentRunner.tsx';

const video = (config = {}) => ({ type: 'video', required: true, config });
const audio = (config = {}) => ({ type: 'audio', required: true, config });

test('typing instead is allowed unless the question switches it off', () => {
  assert.equal(recorded.typedAllowed(video()), true);
  assert.equal(recorded.typedAllowed(audio({ allowTyped: false })), false);
  assert.equal(recorded.typedAllowed({ type: 'short_text' }), false, 'only recorded questions have a typed stand-in');
});

test('a typed answer counts as answered where it is allowed, and only there', () => {
  assert.equal(recorded.answered(video(), { text: 'I built a booking API', typedInstead: true }), true);
  assert.equal(recorded.answered(video(), { text: '   ' }), false);
  assert.equal(recorded.answered(video({ allowTyped: false }), { text: 'typed' }), false);
  assert.equal(recorded.answered(video({ allowTyped: false }), { videoUrl: 'https://x/v.webm' }), true);
});

test('why a question cannot be recorded on this device', () => {
  const ok = { recordingSupported: true, camera: true, mic: true };
  assert.equal(recorded.cannotRecordReason(video(), ok), null);
  assert.equal(recorded.cannotRecordReason(video(), { ...ok, camera: false }), 'no_camera');
  assert.equal(recorded.cannotRecordReason(audio(), { ...ok, camera: false }), null, 'a voice answer needs no camera');
  assert.equal(recorded.cannotRecordReason(audio(), { ...ok, mic: false }), 'no_mic');
  assert.equal(recorded.cannotRecordReason(video(), { ...ok, recordingSupported: false }), 'cannot_record');
});

test('a device failure says which problem it is', () => {
  assert.equal(devices.mediaProblemOf({ name: 'NotAllowedError' }), 'denied');
  assert.equal(devices.mediaProblemOf({ name: 'NotFoundError' }), 'not_found');
  assert.equal(devices.mediaProblemOf({ name: 'NotReadableError' }), 'in_use');
  assert.equal(devices.mediaProblemOf(new Error('?')), 'unknown');
  assert.match(devices.mediaProblemText('mic', 'not_found'), /No microphone was found/);
  assert.match(devices.mediaProblemText('camera', 'in_use'), /another app/);
  assert.match(devices.mediaProblemText('mic', 'denied'), /allow the microphone/);
});

test('a big recording is sent in pieces that cover it exactly, none but the last under 5MB', () => {
  const MB = 1024 * 1024;
  assert.deepEqual(upload.uploadRanges(3 * MB), [{ start: 0, end: 3 * MB }], 'a small one goes in one request');
  for (const size of [6 * MB + 1, 13 * MB, 20 * MB, 24 * MB - 7]) {
    const ranges = upload.uploadRanges(size);
    assert.equal(ranges[0].start, 0);
    assert.equal(ranges[ranges.length - 1].end, size);
    ranges.forEach((r, i) => {
      if (i) assert.equal(r.start, ranges[i - 1].end, 'pieces are contiguous');
      if (i < ranges.length - 1) assert.ok(r.end - r.start >= 5 * MB, 'only the last piece may be small');
    });
    if (ranges.length > 1) assert.ok(ranges[ranges.length - 1].end - ranges[ranges.length - 1].start >= 5 * MB, `a tiny tail piece is merged (${size})`);
  }
  assert.equal(upload.pieceRetryDelay(0), 2000);
  assert.equal(upload.pieceRetryDelay(10), 30000, 'the wait between tries is capped');
});

test('the runner asks for the camera and the microphone separately', () => {
  const source = read(RUNNER);
  assert.doesNotMatch(source, /getUserMedia\(\{ video: true, audio:/, 'camera and mic are still requested in one call');
  assert.match(source, /requestDevice\('camera'[,)]/);
  assert.match(source, /requestDevice\('mic'[,)]/);
});

test('the runner offers a typed answer for a recorded question it cannot record', () => {
  const source = read(RUNNER);
  assert.match(source, /typedInstead: true/);
  assert.match(source, /cannotRecordReason\(/);
  assert.match(source, /onCannotRecord/);
});

test('time running out offline waits for the connection instead of retrying every second', () => {
  const source = read(RUNNER);
  const tick = source.slice(source.indexOf('// ── The clock'), source.indexOf('// ── Setup'));
  assert.match(tick, /navigator\.onLine === false/, 'the clock no longer checks for a connection before auto-submitting');
});

test('unsent recordings are kept on the device', () => {
  assert.match(read(RUNNER), /useAnswerUploads\(uploadTargets, \{ storageKey:/);
  assert.match(read('lib/proctoring/useAnswerUploads.ts'), /keepTake\(/);
});

test('upload progress never goes past 100%', () => {
  assert.equal(upload.clampFraction(1.0123), 1, 'the form around the file made it read 101%');
  assert.equal(upload.clampFraction(-0.2), 0);
  assert.equal(upload.clampFraction(Number.NaN), 0);
  assert.equal(upload.clampFraction(0.42), 0.42);
  const source = read('lib/proctoring/videoUpload.ts');
  assert.match(source, /e\.loaded \/ e\.total/, 'progress is a fraction of the request, not of the file size');
  assert.doesNotMatch(source, /loaded \/ Math\.max\(1, blob\.size\)/);
  assert.match(read('components/proctoring/VideoAnswer.tsx'), /Math\.min\(100, Math\.max\(0, Math\.round\(upload\.progress \* 100\)\)\)/);
});
