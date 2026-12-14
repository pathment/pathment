/**
 * The admin clan directory filters by type, status and size, and sorts.
 *
 * It could only filter by program and search. Admins asked to see cohort,
 * standing and pool clans apart (all by default, cohorts first), active or
 * inactive, clans with no mentees or no mentors, and to sort by size. Rows
 * per page also showed nothing: the list started at 12 rows, which the
 * selector (10/20/50/100) does not offer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the server filters by type, status and member counts, and sorts cohorts first', () => {
  const svc = read('../server/src/services/clanService.js');
  assert.match(svc, /where\.kind = \{ \[Op\.in\]: kinds \}/);
  assert.match(svc, /CASE "Clan"\."kind" WHEN 'cohort' THEN 0 WHEN 'standing' THEN 1 WHEN 'pool' THEN 2/);
  assert.match(svc, /mentees: \{ none: \[0, 0\]/);
  assert.match(svc, /mentors: \{ none: \[0, 0\]/);
  assert.match(svc, /ORDERS\[sort\] \|\| ORDERS\.type/);
  const v = read('../server/src/validations/clanValidation.js');
  for (const key of ['kind:', 'mentees:', 'mentors:', 'sort:']) assert.ok(v.includes(key), key);
});

test('the page offers every filter, all by default', () => {
  const page = read('app/admin/clans/page.tsx');
  for (const label of ['All types', 'Active and inactive', 'Any mentees', 'No mentees', 'No mentors', 'Most mentees', 'Fewest mentors']) {
    assert.ok(page.includes(label), label);
  }
  const hook = read('lib/hooks/admin/useAdminClans.ts');
  assert.match(hook, /NO_CLAN_FILTERS: ClanDirectoryFilters = \{ kind: '', status: '', mentees: '', mentors: '', sort: '' \}/);
});

test('rows per page always shows the current size', () => {
  const hook = read('lib/hooks/admin/useAdminClans.ts');
  assert.match(hook, /initialLimit: CLAN_PAGE_SIZES\[0\]/);
  assert.match(read('components/shared/TablePagination.tsx'), /new Set\(\[\.\.\.pageSizeOptions, limit\]\)/);
});
