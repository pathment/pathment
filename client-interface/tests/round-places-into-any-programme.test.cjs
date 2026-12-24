const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * A round can send people to any programme's clans.
 *
 * Both places that choose a clan for a round (its settings and the move
 * drawer) offer the same programme menu over the same shared clan board, open
 * on active clans, and never trap anybody behind that starting filter.
 */
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the settings and the move drawer share the programme menu and the clan board', () => {
  for (const file of ['components/admin/rounds/RoundClanTargets.tsx', 'components/admin/rounds/RoundSelection.tsx']) {
    const src = read(file);
    assert.match(src, /<ProgramPicker/, `${file} should offer other programmes`);
    assert.match(src, /<ClanBoard/, `${file} should draw clans with the shared board`);
    assert.match(src, /initialFilters=\{ACTIVE_ONLY\}/, `${file} should open on active clans`);
    assert.match(src, /'kind'/, `${file} should filter standing and cohort clans`);
  }
  assert.match(read('components/admin/rounds/RoundSettings.tsx'), /<RoundClanTargets/);
});

test('a starting filter can always be cleared, however few clans there are', () => {
  // The bar used to show only past four clans; with a filter already on, that
  // would hide a small programme's inactive clans with no way to reach them.
  assert.match(read('components/shared/clan-suggest/ClanBoard.tsx'), /clans\.length > 4 \|\| \(clans\.length > 0 && activeFilterCount\(filters\) > 0\)/);
});

test('a clan ticked among several is a checkbox, not a radio', () => {
  assert.match(read('components/shared/clan-suggest/ClanCard.tsx'), /role=\{multiple \? 'checkbox' : 'radio'\}/);
});
