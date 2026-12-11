/**
 * Move clans, and the suggestion screens it shares its parts with.
 *
 *  - The handover pool's "Move clans" tab is behind `clan.merge`, and the
 *    Handover pool tab opens for whoever holds it OR `mentee.transfer` — so a
 *    clan mover, who holds nothing else in the admin area, can reach it.
 *  - The admin tab bar honours `anyOf` the way the sidebar does. It ignored
 *    it, which hid every tab gated that way (Selection pools too).
 *  - The rows every placement screen shares pick a clan with SelectMenu, not
 *    a native <select>: searchable, with the clan's facts on a second line and
 *    full clans shown but not choosable.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the Handover pool tab opens for a clan mover', () => {
  const src = read('lib/config/adminWorkspaces.ts');
  const block = src.slice(src.indexOf('"/admin/pool"'), src.indexOf('"/admin/pool"') + 300);
  assert.match(block, /anyOf:\s*\[\s*"mentee\.transfer",\s*"clan\.merge"\s*\]/);
});

test('the admin tab bar honours anyOf, like the sidebar', () => {
  const src = read('components/admin/AdminWorkspaceTabs.tsx');
  assert.match(src, /tab\.anyOf\s*\|\|\s*canAny\(tab\.anyOf\)/);
});

test('Move clans is shown to clan.merge, and alone to somebody who holds nothing else here', () => {
  const page = read('app/admin/pool/page.tsx');
  assert.match(page, /can\(PERMISSIONS\.CLAN_MERGE\)/);
  assert.match(page, /!canHandle \? 'move'/);
  assert.match(page, /<MoveClans \/>/);
  assert.match(read('lib/config/permissions.ts'), /CLAN_MERGE:\s*'clan\.merge'/);
});

test('Move clans says what will happen before it happens, and follows the run', () => {
  const src = read('components/shared/pool/MoveClans.tsx');
  assert.match(src, /clanMoveApi\.preview/);
  assert.match(src, /suggestedId=\{preview\.suggestedClanId\}/);
  assert.match(src, /useConfirm/);
  assert.match(src, /refetchInterval/);
});

test('placement rows pick a clan with SelectMenu, never a native select', () => {
  const src = read('components/shared/clan-suggest/PlacementRows.tsx');
  assert.doesNotMatch(src, /<select[\s>]/);
  assert.match(src, /<SelectMenu/);
  assert.match(src, /disabled: blocked/);
  // A long list is worked as groups: search, filters, and send-all.
  assert.match(src, /Needs a clan/);
  assert.match(src, /Send all \{movable\.length\} showing to/);
});

// ---- Spreading a move over several clans, or splitting it by gender ----
const ts = require('typescript');
function loadTs(rel) {
  const file = path.resolve(__dirname, '..', rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out)(require, mod, mod.exports);
  return mod.exports;
}
const { spreadEvenly, splitByGender, overfilled } = loadTs('lib/clans/spreadMove.ts');
const people = (spec) => [...spec].map((g, i) => ({ id: `m${i}`, gender: g === 'f' ? 'female' : g === 'm' ? 'male' : null }));
const sizes = (a) => Object.fromEntries([...a.groups].map(([id, ms]) => [id, ms.length]));

test('spreading evens the clans out, counting who is already there', () => {
  const a = spreadEvenly(people('ffffmmmm'), [{ id: 'A', seated: 0 }, { id: 'B', seated: 2 }]);
  assert.deepEqual(sizes(a), { A: 5, B: 3 });
  assert.equal(a.unplaced.length, 0);
});

test('spreading shares girls and boys out rather than sending all of one to a clan', () => {
  const a = spreadEvenly(people('mmmmffff'), [{ id: 'A', seated: 0 }, { id: 'B', seated: 0 }]);
  for (const ms of a.groups.values()) {
    assert.equal(ms.filter((m) => m.gender === 'female').length, 2);
    assert.equal(ms.filter((m) => m.gender === 'male').length, 2);
  }
});

test('spreading never goes past a clan\'s room, and says who did not fit', () => {
  const a = spreadEvenly(people('ffffff'), [{ id: 'A', seated: 0, room: 2 }, { id: 'B', seated: 0, room: 1 }]);
  assert.deepEqual(sizes(a), { A: 2, B: 1 });
  assert.equal(a.unplaced.length, 3);
});

test('splitting by gender sends each side to its clan, and the not-stated where asked', () => {
  const a = splitByGender(people('ffm?'), { girls: 'G', boys: 'B', unstated: 'girls' });
  assert.deepEqual(sizes(a), { G: 3, B: 1 });
  const same = splitByGender(people('fm'), { girls: 'X', boys: 'X', unstated: 'boys' });
  assert.deepEqual(sizes(same), { X: 2 });
  const halfPicked = splitByGender(people('fm'), { girls: 'G', boys: null, unstated: 'boys' });
  assert.equal(halfPicked.unplaced.length, 1);
});

test('overfilled names the clans a group would overrun', () => {
  const a = splitByGender(people('fff'), { girls: 'G', boys: 'B', unstated: 'boys' });
  assert.deepEqual([...overfilled(a.groups, [{ id: 'G', seated: 5, room: 1 }, { id: 'B', seated: 0, room: null }])], [['G', 2]]);
});

test('Move clans offers one clan, a spread, or girls and boys apart, one run per destination', () => {
  const src = read('components/shared/pool/MoveClans.tsx');
  assert.match(src, /All into one clan/);
  assert.match(src, /Spread over clans/);
  assert.match(src, /Girls and boys apart/);
  assert.match(src, /menteeIds: ms\.map\(\(m\) => m\.id\)/);
  assert.match(src, /<MoveRuns ids=\{moveIds\}/);
});

test('spreading respects who a clan is for', () => {
  const a = spreadEvenly(people('ffmm?'), [{ id: 'G', seated: 0, audience: 'female' }, { id: 'X', seated: 50, audience: null }]);
  assert.deepEqual(a.groups.get('G').map((m) => m.gender), ['female', 'female']);
  assert.deepEqual(a.groups.get('X').map((m) => m.gender), ['male', 'male', null]);
  const boysOnly = spreadEvenly(people('f'), [{ id: 'B', seated: 0, audience: 'male' }]);
  assert.equal(boysOnly.unplaced.length, 1);
});

// ---- One search and set of filters for every clan picker ----
const filterMod = (() => {
  const file = path.resolve(__dirname, '../lib/clans/filter.ts');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  const req = (n) => (n === './suggest' ? loadTs('lib/clans/suggest.ts') : require(n));
  new Function('require', 'module', 'exports', out)(req, mod, mod.exports);
  return mod.exports;
})();
const { NO_FILTERS, filterClans, facetCounts } = filterMod;
const C = (id, over = {}) => ({ id, name: id, kind: 'cohort', audience: null, levels: ['beginner'], inactive: false, cap: 10, seated: 2, active: 2, paused: 0, lead: { id: 'l', name: 'Kashif Rehman' }, ...over });
const board = [
  C('Alpha'), C('Beta', { kind: 'standing' }), C('Girls Circle', { audience: 'female', levels: ['advanced'] }),
  C('Night Owls', { audience: 'male', inactive: true }), C('Old', { frozen: true }),
];

test('the clan search matches name, mentor and level, every word', () => {
  assert.deepEqual(filterClans(board, { ...NO_FILTERS, q: 'kashif girls' }).map((c) => c.id), ['Girls Circle']);
  assert.deepEqual(filterClans(board, { ...NO_FILTERS, q: 'advanced' }).map((c) => c.id), ['Girls Circle']);
});

test('clan filters combine, and each facet counts given the others', () => {
  const f = { ...NO_FILTERS, availability: 'taking', audience: 'mixed' };
  assert.deepEqual(filterClans(board, f).map((c) => c.id), ['Alpha', 'Beta', 'Old']);
  assert.deepEqual(filterClans(board, { ...NO_FILTERS, state: 'finished' }).map((c) => c.id), ['Old']);
  const kinds = facetCounts(board, { ...NO_FILTERS, availability: 'taking' }, 'kind');
  assert.equal(kinds.standing, 1);
  assert.equal(kinds.cohort, 3);
});

test('every clan picker gets the search and filters, not just taking / not taking', () => {
  const src = read('components/shared/clan-suggest/ClanBoard.tsx');
  assert.match(src, /<ClanFilterBar/);
  assert.doesNotMatch(src, /'Not taking people'\]\] as const/);
  const move = read('components/shared/pool/MoveClans.tsx');
  assert.equal((move.match(/<ClanFilterBar/g) || []).length, 2);
  // Who moves and where are planned in a wide drawer, on one screen.
  assert.match(move, /<Drawer[\s\S]*?width="2xl"/);
  assert.match(move, /setPlanning\(true\)/);
});
