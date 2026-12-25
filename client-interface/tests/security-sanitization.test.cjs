const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const SANITIZED_HTML_SINKS = [
  'app/mentor/tasks/[id]/feedback/page.tsx',
  'app/admin/programs/[id]/page.tsx',
  'app/mentor/programs/[id]/page.tsx',
  'app/(public)/programs/[id]/page.tsx',
  'app/mentee/tasks/[id]/page.tsx',
  'app/mentee/tasks/[id]/submit/page.tsx',
  'app/mentee/feedback/[id]/page.tsx',
  'app/mentee/quizzes/[taskId]/page.tsx',
  'components/mentee/TaskDrawer.tsx',
  'components/mentor/ReviewDrawer.tsx',
  'components/mentor/MenteeTaskDrawer.tsx',
  'components/mentor/StepCustomizeModal.tsx',
  'components/mentor/RoadmapStepsDrawer.tsx',
  'components/shared/ChangelogMount.tsx',
  'components/shared/ChangelogDrawer.tsx',
];

test('every rich-text dangerouslySetInnerHTML sink routes through sanitizeHtml', () => {
  for (const file of SANITIZED_HTML_SINKS) {
    const src = read(file);
    const matches = [...src.matchAll(/dangerouslySetInnerHTML=\{\{\s*__html:\s*([^}]+)\}\}/g)];
    assert.ok(matches.length > 0, `expected dangerouslySetInnerHTML in ${file}`);
    for (const m of matches) {
      assert.match(
        m[1].trim(),
        /^sanitizeHtml\(/,
        `raw unsanitized dangerouslySetInnerHTML in ${file}: ${m[1].trim()}`
      );
    }
  }
});

test('richText sanitizer uses DOMParser allowlist rather than regex blocklist', () => {
  const src = read('lib/utils/richText.ts');
  assert.match(src, /new DOMParser\(\)/);
  assert.match(src, /ALLOWED_TAGS/);
  assert.match(src, /DROP_SUBTREE_TAGS/);
});

test('url helpers reject javascript/data/vbscript URIs', () => {
  const src = read('lib/utils/url.ts');
  assert.match(src, /javascript\|data\|vbscript\|file/);
  assert.match(src, /export function safeHref/);
});

test('next.config.ts defines core security headers', () => {
  const src = read('next.config.ts');
  assert.match(src, /X-Frame-Options/);
  assert.match(src, /X-Content-Type-Options/);
  assert.match(src, /Referrer-Policy/);
});
