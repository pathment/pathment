const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * The shared assessment preview is opened by people outside Pathment. The
 * server sends them the applicant's view only, but the page must not offer an
 * answer key either: that toggle belongs to the admin's overlay.
 */
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the shared page renders the page variant, never the admin overlay', () => {
  const page = read('app/(public)/assessment-preview/[token]/page.tsx');
  assert.match(page, /variant="page"/);
  assert.match(page, /publicApi\.getAssessmentPreview/);
});

test('the answer key toggle exists only in the overlay', () => {
  const preview = read('components/admin/AssessmentPreview.tsx');
  const key = preview.indexOf('/>Answer key');
  const guard = preview.lastIndexOf('{overlay && (', key);
  assert.ok(key > 0 && guard > 0 && key - guard < 600, 'the Answer key button must sit inside the overlay-only block');
});

test('the shared link names its workspace, so the lookup stays inside it', () => {
  const panel = read('components/admin/AssessmentSharePanel.tsx');
  assert.match(panel, /\/w\/\$\{slug\}/);
  assert.match(panel, /\/assessment-preview\//);
});
