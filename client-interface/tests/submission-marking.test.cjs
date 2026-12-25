const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.join(__dirname, '..');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(root, 'lib/assessments/marking.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { markOf, markingSummary } = mod.exports;
const q = (id, type, points, key) => ({ id, type, points, prompt: id, position: 0, correctOptionIds: key });

test('multiple choice is all or nothing, as the server marks it', () => {
  const multi = q('m', 'multi_select', 4, ['a', 'b']);
  assert.equal(markOf(multi, { optionIds: ['b', 'a'] }), 'right');
  assert.equal(markOf(multi, { optionIds: ['a'] }), 'wrong');
  assert.equal(markOf(multi, { optionIds: ['a', 'b', 'c'] }), 'wrong');
  assert.equal(markOf(multi, {}), 'blank');
});

test('anything they wrote, recorded, linked or uploaded waits for a person', () => {
  for (const a of [{ text: 'x' }, { videoUrl: 'u' }, { link: 'l' }, { fileUrl: 'f' }]) assert.equal(markOf(q('t', 'long_text', 5), a), 'review');
  assert.equal(markOf(q('t', 'audio', 5), { text: '  ' }), 'blank');
});

test('the automatic score is out of what is marked automatically, not the whole paper', () => {
  const s = markingSummary([q('1', 'mcq', 3, ['a']), q('2', 'mcq', 4, ['a']), q('3', 'code', 10), q('4', 'audio', 8)], { 1: { optionIds: ['a'] }, 2: { optionIds: ['b'] }, 3: { text: 'x' } });
  assert.deepEqual(s, { autoMax: 7, right: 1, autoCount: 2, reviewMax: 18, reviewCount: 1, blankCount: 1 });
});
