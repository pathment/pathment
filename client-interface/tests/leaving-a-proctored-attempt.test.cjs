const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Leaving a proctored attempt: a warning every time they come back, never an
 * automatic submit, and every leave measured for the reviewer. The same guard runs assessments,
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
const review = load('lib/proctoring/review.ts');

test('nothing submits an attempt because they left', () => {
  for (const f of ['lib/proctoring/useExamLockdown.ts', 'components/proctoring/useExamGuard.tsx', 'components/apply/AssessmentRunner.tsx', 'app/mentee/quizzes/[taskId]/page.tsx', 'app/mentee/interviews/[taskId]/page.tsx']) {
    assert.doesNotMatch(read(f), /onEnd: \(why|leftPage|auto_submitted/, f);
  }
  assert.match(read('components/proctoring/useExamGuard.tsx'), /lock\.awayOpen\) cover = <LeftOverlay/);
});

test('the way on without a device is a button, there as soon as something is wrong', () => {
  const runner = read('components/apply/AssessmentRunner.tsx');
  assert.match(runner, /const maySkipCam = !cameraRequired && !camSkipped && \(camProblem \? camProblem !== 'not_found' : badPicture\);/);
  assert.match(runner, /const maySkipMic = !micRequired && !micSkipped && !!micProblem/);
  assert.match(runner, /<CheckAction onClick=\{\(\) => setCamSkipped\(true\)\}[^>]*icon=.*Continue without a camera/);
  assert.match(runner, /<CheckAction onClick=\{\(\) => setMicSkipped\(true\)\}[^>]*icon=.*Type my spoken answers/);
});

test('only an intake assessment lets a broken camera go, and the reviewer is told', () => {
  const runner = read('components/apply/AssessmentRunner.tsx');
  assert.match(runner, /onWithoutCamera: cameraRequired \? undefined/);
  assert.match(runner, /active: attempt && \(proctored \|\| sessionCamera\)/, 'without a camera the rest must still be watched');
  assert.equal(runner.match(/log\('camera_unavailable'/g).length, 2);
  for (const f of ['app/mentee/quizzes/[taskId]/page.tsx', 'app/mentee/interviews/[taskId]/page.tsx']) assert.doesNotMatch(read(f), /onWithoutCamera/);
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

test('leaving is totalled: how often, how often they came back, how long', () => {
  const rows = review.buildTimeline([
    { type: 'left_assessment', at: at(0) }, { type: 'returned_to_assessment', at: at(10), meta: { awayMs: 10_000 } },
    { type: 'left_assessment', at: at(60) },
    { type: 'returned_to_assessment', at: at(100), meta: { awayMs: 38_000, closed: true } }, // the server's guess
    { type: 'returned_to_assessment', at: at(101), meta: { awayMs: 40_000, closed: true } }, // the browser's own
    { type: 'left_assessment', at: at(200) }, // never came back
  ], []);
  assert.deepEqual(review.leaveTotals(rows), { left: 3, back: 2, awayMs: 50_000, longestMs: 40_000 });
});

test('risk follows the written rule', () => {
  const risk = (types) => review.attemptRisk(review.buildTimeline(types.map((type, i) => ({ type, at: at(i * 120) })), []));
  assert.equal(risk(['context_menu_blocked', 'copy_blocked', 'connection_lost']), 'low');
  assert.equal(risk(['screenshot_key', 'paste_blocked', 'fullscreen_exit']), 'medium');
  assert.equal(risk(['left_assessment']), 'medium');
  assert.equal(risk(['camera_covered', 'left_assessment', 'multiple_monitors']), 'high');
  assert.equal(risk(['auto_submitted_left_page']), 'high');
  assert.equal(risk(['camera_unavailable']), 'low', 'a broken camera alone is not held against them');
  const away = (awayMs) => review.attemptRisk(review.buildTimeline([{ type: 'left_assessment', at: at(0) }, { type: 'returned_to_assessment', at: at(500), meta: { awayMs } }], []));
  assert.equal(away(20_000), 'medium');
  assert.equal(away(120_000), 'high');
});
