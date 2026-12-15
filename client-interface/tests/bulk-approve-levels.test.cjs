/**
 * The intake toolbar approves a selection's levels at once, after showing
 * the server's dry-run counts, and lets the admin choose the suggested level,
 * the applicant's own answer, or one level for everyone.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the toolbar offers Approve levels for a selection', () => {
  const t = read('components/admin/IntakeScoreToolbar.tsx');
  assert.match(t, /Approve levels \(\{selectedIds\.length\}\)/);
  assert.match(t, /<BulkApproveLevels/);
  assert.match(read('app/admin/cohorts/[id]/page.tsx'), /levels=\{Array\.isArray\(cohort\?\.levels\)/);
});

test('the dialog previews with a dry run and approves in batches', () => {
  const d = read('components/admin/BulkApproveLevels.tsx');
  for (const choice of ["'recommended'", "'self'", "'level'"]) assert.ok(d.includes(choice), choice);
  assert.match(d, /dry: true/);
  assert.match(d, /selectedIds\.slice\(i, i \+ CHUNK\)/);
  assert.match(read('lib/services/intake-api.ts'), /bulk-confirm-level/);
});

test('the server route is admin-only', () => {
  assert.match(read('../server/src/routes/intake.js'), /bulk-confirm-level', \.\.\.adminOnly/);
});
