const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/**
 * Starting an intake assessment: the instructions an applicant reads, and the
 * checks that a camera, a microphone and the screens really are fine before
 * the clock starts.
 *
 *   - a camera that opens but sends a black, flat or frozen picture is caught
 *     (the browser alone calls it "working");
 *   - a microphone has to actually pick up a voice;
 *   - a proctored attempt can't begin with a second screen extending the
 *     desktop, and one plugged in mid-attempt stops the questions;
 *   - the written steps follow the paper: no screen-share step for an
 *     unproctored one, no clock step for an untimed one.
 */
function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  const req = (id) => (id.startsWith('@/') ? load(path.resolve(__dirname, '..', `${id.slice(2)}.ts`)) : require(id));
  new Function('require', 'module', 'exports', source)(req, mod, mod.exports);
  return mod.exports;
}
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const checks = load(path.join(root, 'lib/proctoring/checks.ts'));
const launch = load(path.join(root, 'lib/assessments/launch.ts'));
const RUNNER = 'components/apply/AssessmentRunner.tsx';

/** An RGBA frame of `n` pixels, each from `px(i)` → [r, g, b]. */
const frame = (n, px) => {
  const d = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) { const [r, g, b] = px(i); d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = 255; }
  return d;
};

test('a black or one-colour picture reads as blank, a real one does not', () => {
  const black = frame(3072, () => [3, 3, 3]);
  const grey = frame(3072, () => [128, 128, 128]); // a shutter or a placeholder card
  const face = frame(3072, (i) => { const v = 40 + ((i * 37) % 180); return [v, v * 0.9, v * 0.8]; });
  assert.equal(checks.isBlankFrame(checks.frameStats(black, 1)), true);
  assert.equal(checks.isBlankFrame(checks.frameStats(grey, 1)), true, 'a flat colour has no picture in it');
  assert.equal(checks.isBlankFrame(checks.frameStats(face, 1)), false);
});

test('frames that never change read as frozen; sensor noise does not', () => {
  const a = frame(3072, (i) => { const v = 60 + (i % 120); return [v, v, v]; });
  const noisy = frame(3072, (i) => { const v = 60 + (i % 120) + ((i * 7) % 3) - 1; return [v, v, v]; });
  assert.equal(checks.frameDifference(a, a, 1), 0);
  assert.ok(checks.frameDifference(a, noisy, 1) > 0.15, 'a live camera always moves a little');
});

test('the picture and the problem text say what to do', () => {
  assert.match(checks.pictureProblemText('blank'), /privacy cover/);
  assert.match(checks.pictureProblemText('frozen'), /isn’t moving/);
  assert.equal(checks.pictureProblemText('ok'), '');
});

test('a proctored start is refused with a second screen, a blank picture or an unheard mic, before the clock', () => {
  const source = read(RUNNER);
  const fn = source.slice(source.indexOf('const startFromSetup'), source.indexOf('const startFromSetup') + 2000);
  const begins = fn.indexOf('await begin()');
  for (const gate of ['extendedScreen === true', "picture !== 'ok'", '!micHeard']) {
    const at = fn.indexOf(gate);
    assert.ok(at > -1, `startFromSetup no longer checks ${gate}`);
    assert.ok(at < begins, `${gate} is checked after the clock starts`);
  }
});

test('a second screen plugged in mid-attempt stops the questions and is logged', () => {
  const source = read(RUNNER);
  assert.match(source, /extendedScreen === true\) \{ toast\.error\('Disconnect your second screen/);
  const guard = read('components/proctoring/useExamGuard.tsx');
  assert.match(guard, /secondScreen === true\) cover = <SecondScreenOverlay/);
  assert.match(guard, /log\('multiple_monitors'/);
  assert.match(read('lib/proctoring/checks.ts'), /isExtended/);
});

const facts = (over = {}) => ({
  title: 'Intake', minutes: 40, timed: true, proctored: true, questionCount: 18,
  sections: [{ name: 'Maths', count: 5 }, { name: 'Logic', count: 6 }], hasVideo: false, hasAudio: true,
  anyTypable: true, oneSitting: true, needsCheck: true, ...over,
});

test('the steps follow the paper', () => {
  const full = launch.buildInstructionSteps(facts()).map((s) => s.title);
  assert.ok(full.includes('Use one screen and share it'));
  assert.ok(full.includes('The clock starts when you press Begin'));
  assert.ok(full.includes('Speak your answers out loud'));
  assert.equal(full[full.length - 1], 'Submit when you finish');

  const plain = launch.buildInstructionSteps(facts({ proctored: false, timed: false, hasAudio: false, needsCheck: false, oneSitting: false })).map((s) => s.title);
  assert.ok(!plain.includes('Use one screen and share it'), 'no screen step when it is not proctored');
  assert.ok(!plain.includes('The clock starts when you press Begin'), 'no clock step when it is not timed');
  assert.ok(!plain.includes('Check your setup'), 'no device check when nothing is recorded');

  const text = launch.buildInstructionSteps(facts()).map((s) => s.body).join(' ');
  assert.match(text, /40 minutes/);
  assert.match(text, /18 questions in 2 parts: Maths, Logic/);
  assert.doesNotMatch(text, / — | - /, 'the steps are sentences, not dashed fragments');
});

test('sections are counted in order', () => {
  const q = (section) => ({ config: section ? { section } : {} });
  assert.deepEqual(launch.sectionsOf([q('A'), q('A'), q('B'), q(''), q('B')]), [{ name: 'A', count: 2 }, { name: 'B', count: 2 }]);
});

// ── Taking it: one question at a time, the clock in sight, a hard lockdown ──

const prompt = load(path.join(root, 'lib/assessments/prompt.ts'));

test('pseudocode inside a question shows as code, numbered points as a list, sentences as prose', () => {
  const kinds = (s) => prompt.promptParts(s).map((p) => p.kind);
  assert.deepEqual(kinds('Read this pseudocode:\n\nprice1 = 20\nprice2 = 30\ntotal = price1 + price1\nprint(total)\n\nThe expected result is 50.'), ['text', 'code', 'text']);
  assert.deepEqual(kinds('What is the final value?\n\ntotal = 0\nfor n in [2, 5, 4, 7]:\n    if n > 3:\n        total = total + n\n    else:\n        total = total - 1'), ['text', 'code']);
  assert.deepEqual(kinds('Four steps:\n\nVisited the website: 1,000\nCreated an account: 600\n\nWhich step?'), ['text', 'text', 'text']);
  assert.deepEqual(kinds('Explain:\n\n1. What you are trying to achieve.\n2. What problem you are facing.'), ['text', 'list']);
});

test('one question is shown at a time, with a review page before submitting', () => {
  const source = read(RUNNER);
  assert.match(source, /const q = reviewing \? null : questions\[index\]/);
  assert.doesNotMatch(source, /questions\.map\(\(q, idx\) => \{/, 'the runner went back to listing every question at once');
  assert.match(source, /setIndex\(questions\.length\)/, 'a submit with gaps no longer goes to the review page');
});

test('the clock is always on screen and warns under the clock, not in a toast', () => {
  const source = read(RUNNER);
  assert.match(source, /<ExamTimer remaining=\{remaining\}/);
  assert.match(source, /setTimeNote\('1 minute left/);
  assert.doesNotMatch(source, /toast\.warning\('1 minute/);
});

test('a proctored attempt locks down: paste, shortcuts and leaving', () => {
  const source = read(RUNNER);
  assert.match(source, /useExamGuard\(\{/);
  assert.match(source, /\{guard\.overlays\}/);
  assert.match(source, /take\.recording\) \{ toast\.message\('Stop the recording before you move/);
  const lock = read('lib/proctoring/useExamLockdown.ts');
  for (const event of ["'paste'", "'cut'", "'drop'", "'selectstart'", "'keydown'", "'visibilitychange'", "'blur'", "'beforeunload'"]) {
    assert.ok(lock.includes(event), `the lockdown no longer listens for ${event}`);
  }
  assert.match(lock, /refuse\('paste_blocked'\)/);
  assert.match(lock, /key === 'f12'/);
});

test('leaving is warned about and recorded, and the applicant is told before they start', () => {
  const source = read(RUNNER);
  const text = launch.buildInstructionSteps(facts()).map((s) => s.body).join(' ');
  assert.match(text, /you get a warning when you come back/);
  assert.match(text, /If one is missing or broken you can still take the assessment/);
  assert.doesNotMatch(launch.buildInstructionSteps(facts({ mustRecord: true })).map((s) => s.body).join(' '), /missing or broken you can still/);
  assert.doesNotMatch(text, /stay away for more than|leave a second time/);
  assert.doesNotMatch(source + read('components/proctoring/ProctorUI.tsx'), /Duplicate/, 'a duplicated display is a second screen the check cannot see');
});
