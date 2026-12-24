const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * The shared assessment preview is opened by people outside Pathment. The
 * server sends them the applicant's view only, and the page shows it on the
 * applicant's own screens, without saving, sending or watching anything.
 */
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the shared page runs the applicant’s own runner, in preview mode', () => {
  const page = read('app/(public)/assessment-preview/[token]/page.tsx');
  assert.match(page, /<AssessmentRunner/);
  assert.match(page, /preview=\{\{ onRestart/);
  assert.match(page, /publicApi\.getAssessmentPreview/);
  assert.doesNotMatch(page, /components\/admin\//, 'nothing from the admin editor, where the answer key lives');
});

/** Everything that reaches the server or the device is behind the preview check. */
test('a preview never starts, saves, uploads, submits or watches', () => {
  const runner = read('components/apply/AssessmentRunner.tsx');
  assert.match(runner, /const attempt = answering && !previewing;/);
  for (const gated of [
    /sessionId: attempt \? token : null,\s+\/\/ Watched/, // proctor log and snapshots
    /storageKey: previewing \? null : `assessment\.\$\{token\}`, sessionId: attempt/, // recordings
    /storageKey: attempt && !submitted/, // drafts kept on the device
    /if \(!attempt \|\| submitted\) return;/, // autosave
    /preview: previewing,\s+watermark/, // the guard refuses keys and menus, but watches nothing
    /if \(!previewing\) void uploads\.upload/,
  ]) assert.match(runner, gated);
  // Each server call comes after its function has already returned for a preview.
  for (const [fn, call] of [
    ['const begin = async', 'publicApi.startAssessment'],
    ['const handleUpload = async', 'publicApi.uploadFile'],
    ['const submit = async', 'publicApi.submitAssessment'],
  ]) {
    const start = runner.indexOf(fn);
    const body = runner.slice(start, runner.indexOf(call, start));
    assert.ok(start > 0 && /if \(previewing\) \{[\s\S]*?return/.test(body), `${call} must not run in a preview`);
  }
});

test('the shared link names its workspace, so the lookup stays inside it', () => {
  const panel = read('components/admin/AssessmentSharePanel.tsx');
  assert.match(panel, /\/w\/\$\{slug\}/);
  assert.match(panel, /\/assessment-preview\//);
});
