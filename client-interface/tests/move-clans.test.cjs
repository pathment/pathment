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
