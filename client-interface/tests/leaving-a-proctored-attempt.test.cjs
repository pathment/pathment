const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Leaving a proctored attempt: one warning, the second leave submits, and a
 * long absence submits the first time. The same guard runs assessments,
 * quizzes and interviews, and the reviewer reads the result as a timeline.
 */
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
function load(file) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', js)((id) => (id.startsWith('@/') ? load(`${id.slice(2)}.ts`) : require(id)), mod, mod.exports);
  return mod.exports;
}
const leaving = load('lib/proctoring/leaving.ts');
const review = load('lib/proctoring/review.ts');

test('one short leave is a warning; the second, or a long one, ends it', () => {
  assert.equal(leaving.leaveEnds(1, 5000), null);
  assert.equal(leaving.leaveEnds(2, 0), 'left_again');
  assert.equal(leaving.leaveEnds(1, 30_000), 'away_too_long');
});

test('reopening a refreshed page gets time to set the camera and screen up again', () => {
  assert.equal(leaving.leaveEnds(1, 60_000, true), null);
  assert.equal(leaving.leaveEnds(1, 120_000, true), 'away_too_long');
  assert.equal(leaving.leaveEnds(2, 1000, true), 'left_again');
});

test('the server and the browser hold the same numbers', () => {
  const server = fs.readFileSync(path.join(root, '../server/src/proctoring/rules.js'), 'utf8');
  assert.match(server, /LEAVING = \{ limit: 2, longAwayMs: 30 \* 1000, reopenMs: 2 \* 60 \* 1000 \}/);
  assert.deepEqual([leaving.LEAVE_LIMIT, leaving.LONG_AWAY_MS, leaving.REOPEN_MS], [2, 30_000, 120_000]);
});

test('every host uses the one guard, and none hand-rolls the covers', () => {
  for (const f of ['components/apply/AssessmentRunner.tsx', 'app/mentee/quizzes/[taskId]/page.tsx', 'app/mentee/interviews/[taskId]/page.tsx']) {
    const src = read(f);
    assert.match(src, /useExamGuard\(\{/, f);
    assert.match(src, /\{guard\.overlays\}/, f);
    assert.match(src, /guard\.clear\(\)/, f);
    assert.doesNotMatch(src, /<(CameraOffOverlay|ScreenOffOverlay|FullscreenRequiredOverlay)/, f);
  }
});

const at = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, 0) + s * 1000).toISOString();

test('one leave is one row, with how long and the nearest pictures', () => {
  const rows = review.buildTimeline([
    { type: 'attempt_opened', at: at(0) },
    { type: 'window_blur', at: at(60) },
    { type: 'left_assessment', at: at(60.3), meta: { reason: 'window_blur' } },
    { type: 'left_assessment', at: at(60.3), meta: { reason: 'window_blur' } }, // sent twice
    { type: 'returned_to_assessment', at: at(68), meta: { awayMs: 8000 } },
  ], [
    { url: 'far', at: at(400), source: 'camera' }, { url: 'cam', at: at(70), source: 'camera' }, { url: 'scr', at: at(61), source: 'screen' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].awayMs, 8000);
  assert.deepEqual(rows[0].photos.map((p) => p.url), ['cam', 'scr']);
});

test('risk follows the written rule', () => {
  const risk = (types) => review.attemptRisk(review.buildTimeline(types.map((type, i) => ({ type, at: at(i * 120) })), []));
  assert.equal(risk(['context_menu_blocked', 'copy_blocked', 'connection_lost']), 'low');
  assert.equal(risk(['screenshot_key', 'paste_blocked', 'fullscreen_exit']), 'medium');
  assert.equal(risk(['left_assessment']), 'medium');
  assert.equal(risk(['camera_covered', 'left_assessment', 'multiple_monitors']), 'high');
  assert.equal(risk(['auto_submitted_left_page']), 'high');
});
