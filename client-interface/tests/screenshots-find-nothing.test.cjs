const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const mod = { exports: {} };
new Function('require', 'module', 'exports', ts.transpileModule(read('lib/proctoring/useExamLockdown.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)((id) => (id.startsWith('@/') ? {} : require(id)), mod, mod.exports);
const { startsScreenshot, isScreenshotKey, panelDocked } = mod.exports;
const key = (k, m = {}) => ({ key: k, metaKey: false, shiftKey: false, ctrlKey: false, ...m });

test('the page blanks on the Windows key itself, before the S of Win+Shift+S', () => {
  assert.equal(startsScreenshot(key('Meta', { metaKey: true }), false), true);
  assert.equal(startsScreenshot(key('Shift', { shiftKey: true }), false), false, 'typing a capital must not blank the page');
});

test('on a Mac Cmd alone is an everyday key; Cmd+Shift blanks', () => {
  assert.equal(startsScreenshot(key('Meta', { metaKey: true }), true), false);
  assert.equal(startsScreenshot(key('Shift', { metaKey: true, shiftKey: true }), true), true);
});

test('Print Screen and the browser capture shortcut count as screenshots', () => {
  assert.equal(isScreenshotKey(key('PrintScreen')), true);
  assert.equal(isScreenshotKey(key('S', { code: 'KeyS', ctrlKey: true, shiftKey: true })), true);
  assert.equal(isScreenshotKey(key('s', { code: 'KeyS', ctrlKey: true })), false);
});

test('docked developer tools are told apart from zoom', () => {
  const screen = { outerWidth: 1920, outerHeight: 1080 };
  assert.equal(panelDocked({ ...screen, innerWidth: 1920, innerHeight: 1080 }), false);
  assert.equal(panelDocked({ ...screen, innerWidth: 1280, innerHeight: 720 }), false, '150% zoom');
  assert.equal(panelDocked({ ...screen, innerWidth: 1920, innerHeight: 1035 }), false, 'the screen sharing bar');
  assert.equal(panelDocked({ ...screen, innerWidth: 1400, innerHeight: 1080 }), true, 'docked right');
  assert.equal(panelDocked({ ...screen, innerWidth: 1920, innerHeight: 700 }), true, 'docked below');
});

test('the blank is one attribute, not a render, and the question leaves the page behind a cover', () => {
  assert.match(read('lib/proctoring/useExamLockdown.ts'), /toggleAttribute\('data-exam-veil'/);
  assert.match(read('styles/globals.css'), /html\[data-exam-veil\] \.exam-veil \{ display: block/);
  assert.match(read('components/proctoring/useExamGuard.tsx'), /className="exam-veil"/);
  assert.match(read('components/apply/AssessmentRunner.tsx'), /!guard\.covered && <QuestionText/);
});
