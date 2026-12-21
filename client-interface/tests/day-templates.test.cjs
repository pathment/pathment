/**
 * A mentor sets up the same day for mentee after mentee, so the day drawer
 * offers their templates, saves the day they arranged as one, and applies one
 * again after it changes. The words and the shape-matching behind that live
 * in one dependency-free module, and the drawer uses it rather than a second
 * copy of the old mentee-only picker.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function compile(relativePath) {
  const exports = {};
  const code = ts.transpileModule(read(relativePath), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, module: { exports },
    require: (id) => { throw new Error(`lib/schedule/day-templates must stay dependency-free (asked for ${id})`); },
  });
  return exports;
}

const t = compile('lib/schedule/day-templates.ts');
// Objects made inside the vm come from another realm; compare them as data.
const plain = (v) => JSON.parse(JSON.stringify(v));
const slot = (label, time, days) => ({ label, time, ...(days ? { days } : {}) });

test('the day a mentor arranged becomes template blocks, in time order', () => {
  const blocks = t.blocksFromDay([
    slot('Evening reflection', '20:00'),
    slot('Soft Skill Labs', '08:00', 'everyday'),
    slot('Weekend Virality', '09:00', 'weekends'),
  ]);
  assert.deepEqual(plain(blocks), [
    { label: 'Soft Skill Labs', time: '08:00', days: 'everyday' },
    { label: 'Weekend Virality', time: '09:00', days: 'weekends' },
    { label: 'Evening reflection', time: '20:00', days: 'everyday' },
  ]);
});

test('a block with no name or no real time is left out, and a repeat is kept once', () => {
  const blocks = t.blocksFromDay([
    slot('  ', '08:00'),
    slot('Flexible', 'Flexible'),
    slot('Tech Labs', '09:00'),
    slot('tech labs', '09:00'),
  ]);
  assert.deepEqual(plain(blocks.map((b) => b.label)), ['Tech Labs']);
});

test('says whether the day already has a template’s shape', () => {
  const tpl = [{ label: 'Soft Skill Labs', time: '08:00' }, { label: 'Tech Labs', time: '09:00' }];
  assert.equal(t.dayMatches([slot('Tech Labs', '09:00'), slot('soft skill labs', '08:00'), slot('Extra', '21:00')], tpl), true);
  assert.equal(t.dayMatches([slot('Tech Labs', '10:00'), slot('Soft Skill Labs', '08:00')], tpl), false);
  assert.equal(t.dayMatches([], []), false);
});

test('a template reads as its blocks, briefly', () => {
  const tpl = [1, 2, 3, 4, 5].map((n) => ({ label: `B${n}`, time: `0${n}:00` }));
  assert.equal(t.templateSummary(tpl.slice(0, 2)), '01:00 B1 · 02:00 B2');
  assert.equal(t.templateSummary(tpl), '01:00 B1 · 02:00 B2 · 03:00 B3 · +2 more');
  assert.equal(t.templateSummary([]), 'No blocks yet');
  // Older rows can carry a block with no time; it reads as its name alone.
  assert.equal(t.templateSummary([{ label: 'Standup' }, { label: 'Flex', time: 'Flexible' }]), 'Standup · Flexible Flex');
});

test('says what applying did, for each side', () => {
  assert.equal(t.appliedMessage({ added: 3, updated: 0 }, { mine: false }), 'Added 3 blocks to their day');
  assert.equal(t.appliedMessage({ added: 1, updated: 2 }, { mine: false }), 'Added 1 block and retimed 2 on their day');
  assert.equal(t.appliedMessage({ added: 0, updated: 1 }, { mine: false }), 'Retimed 1 block on their day');
  assert.equal(t.appliedMessage({ added: 0, updated: 0 }, { mine: false }), 'Their day already matches this template');
  assert.equal(t.appliedMessage({ added: 2 }, { mine: true }), 'Added 2 blocks to your day');
  assert.equal(t.appliedMessage({ added: 0 }, { mine: true }), 'Your day already has those blocks');
});

test('the planner has one template panel, not a second picker inline', () => {
  const planner = read('components/mentee/DayPlanner.tsx');
  assert.match(planner, /<DayTemplates\b/);
  assert.doesNotMatch(planner, /applySelectableTemplate/);
  const panel = read('components/mentee/DayTemplates.tsx');
  assert.match(panel, /from '@\/lib\/schedule\/day-templates'/);
  // Saving reuses the template endpoints the schedules page already uses.
  assert.match(panel, /scheduleApi\.createTemplate\(/);
  assert.match(panel, /scheduleApi\.updateTemplate\(/);
});
