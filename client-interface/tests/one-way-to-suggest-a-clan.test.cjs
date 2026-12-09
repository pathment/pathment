/**
 * The words and numbers every "which clan?" screen shows about a clan — intake
 * assignment, round placement, the handover pool and a clan change — come from
 * one dependency-free module, and those screens use the shared components
 * rather than drawing their own clan rows.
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
    require: (id) => { throw new Error(`lib/clans/suggest must stay dependency-free (asked for ${id})`); },
  });
  return exports;
}

const s = compile('lib/clans/suggest.ts');
const card = (over = {}) => ({
  id: 'c', name: 'C', status: 'active', inactive: false, active: 0, paused: 0, seated: 0, cap: 25, room: 25, full: false, problem: null, ...over,
});

test('who a clan is for, in words', () => {
  assert.equal(s.audienceLabel('female'), 'Girls');
  assert.equal(s.audienceLabel('male'), 'Boys');
  assert.equal(s.audienceLabel(null), 'Mixed');
  assert.match(s.audienceHint('set'), /admin/i);
  assert.match(s.audienceHint('mentees'), /mentees/i);
  assert.match(s.audienceHint('lead'), /hint/i);
});

test('an admin sets who a clan is for through its tags, keeping the others', () => {
  assert.deepEqual([...s.setAudienceTags(['react', 'Girls'], 'male')], ['react', 'boys']);
  assert.deepEqual([...s.setAudienceTags(['react', 'women'], null)], ['react']);
  assert.equal(s.audienceFromTags(['frontend', 'Ladies']), 'female');
  assert.equal(s.audienceFromTags(['frontend']), null);
});

test('seats, counting the people about to be placed', () => {
  assert.equal(s.seatsText(card({ seated: 12, cap: 25 })), '12 of 25 seats · 13 left');
  assert.equal(s.seatsText(card({ seated: 12, cap: 25 }), 3), '15 of 25 seats · 10 left');
  assert.equal(s.seatsText(card({ seated: 26, cap: 25 })), '26 of 25 seats · full');
  assert.equal(s.seatsText(card({ seated: 7, cap: null })), '7 seated · no limit');
});

test('the summary over a programme\'s clans', () => {
  const sum = s.boardSummary([
    card({ id: 'a', audience: 'female', seated: 20, active: 18, paused: 2, cap: 25 }),
    card({ id: 'b', audience: 'male', seated: 25, active: 25, cap: 25, full: true }),
    card({ id: 'c', inactive: true, status: 'inactive', seated: 3, active: 3 }),
    card({ id: 'd', problem: 'No lead mentor', seated: 0 }),
    card({ id: 'e', seated: 1, active: 1, cap: 10 }),
  ], { a: 2 });
  assert.deepEqual({ ...sum }, {
    total: 5, taking: 2, inactive: 1, full: 1, withProblem: 1,
    freeSeats: 3 + 9, attending: 47, paused: 2, girls: 1, boys: 1, mixed: 3, planned: 2,
  });
  assert.equal(s.boardSummary([card({ cap: null })]).freeSeats, null);
});

test('fit chips say how a clan fits the person, worst first', () => {
  const girls = card({ audience: 'female' });
  const labels = (fit, c = girls) => Array.from(s.fitChips(fit, c), (x) => `${x.tone}:${x.label}`);
  assert.deepEqual(labels({ level: 'match', gender: 'match', country: null }), ['good:Their level', "good:Girls' clan"]);
  assert.deepEqual(labels({ level: 'other', gender: 'other', country: 'other' }), ["bad:Girls' clan", 'warn:Another level', 'warn:Another country']);
  assert.deepEqual(labels({ level: 'open', gender: 'mixed', country: null }, card()), ['ok:Any level', 'ok:Mixed']);
  assert.deepEqual(labels({ level: null, gender: 'lean', country: null }), ['warn:Lead is a woman']);
  assert.deepEqual(labels(null), []);
});

test('a picker lists the suggestion first, clans that can take people next, the rest last', () => {
  const order = Array.from(s.sortForPicking([
    card({ id: 'inactive', name: 'A', inactive: true }),
    card({ id: 'busy', name: 'B', active: 9 }),
    card({ id: 'light', name: 'C', active: 1 }),
    card({ id: 'full', name: 'D', full: true }),
    card({ id: 'pick', name: 'E', active: 20 }),
  ], "pick"), (c) => c.id);
  assert.deepEqual(order, ['pick', 'light', 'busy', 'inactive', 'full']);
});

test('planned counts per clan from a set of rows', () => {
  const m = s.plannedBy([{ clanId: 'a' }, { clanId: 'a' }, { clanId: null }, { clanId: 'b' }]);
  assert.deepEqual({ ...m }, { a: 2, b: 1 });
});

test('every placement screen draws clans with the shared components', () => {
  const uses = {
    'components/admin/AssignToClansDrawer.tsx': ['ClanBoard', 'PlacementRows'],
    'components/shared/pool/PoolSuggestionsPanel.tsx': ['PlacementRows'],
    'components/shared/pool/ClaimDrawer.tsx': ['ClanBoard'],
    'components/admin/rounds/RoundSelection.tsx': ['ClanBoard'],
    'components/admin/pools/SelectionTab.tsx': ['ClanBoard'],
    'components/shared/ClanDestinationPicker.tsx': ['ClanCard'],
  };
  for (const [file, names] of Object.entries(uses)) {
    const src = read(file);
    for (const n of names) assert.match(src, new RegExp(`\\b${n}\\b`), `${file} should use ${n}`);
  }
});
