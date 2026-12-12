/**
 * Submitted files download under the name they were uploaded with.
 *
 * They live on Cloudinary (another origin), where `<a download>` is ignored:
 * a PDF came down as "file_rxxp5f", no extension, and looked corrupt. The
 * download is fetched and saved from a blob instead; names stored mangled
 * ("Engineer â€" for "Engineer –") are shown as written.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
const load = (rel) => {
  const out = ts.transpileModule(read(rel), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out)(require, mod, mod.exports);
  return mod.exports;
};
const { displayFileName, saveAsName } = load('lib/utils/download.ts');

test('a name stored mangled is shown as it was written', () => {
  const name = 'Full-Stack & Mobile Software Engineer – Real-Time Ride-Sharing (18).pdf';
  const mangled = Buffer.from(name, 'utf8').toString('latin1');
  assert.equal(displayFileName(mangled), name);
  assert.equal(displayFileName('café.pdf'), 'café.pdf');
  assert.equal(displayFileName('تقرير.pdf'), 'تقرير.pdf');
  assert.equal(displayFileName(null), '');
});

test('the saved name keeps its extension and drops characters no disk allows', () => {
  assert.equal(saveAsName('a/b:c?.pdf'), 'a_b_c_.pdf');
  assert.equal(saveAsName(''), 'download');
});

test('submitted files download from a blob, not a cross-origin <a download>', () => {
  for (const rel of ['components/shared/SubmissionFileList.tsx', 'components/mentee/pool/PoolTaskDetail.tsx', 'components/admin/PerformanceEvidenceDrawer.tsx']) {
    const src = read(rel);
    assert.match(src, /downloadAs\(/, rel);
    assert.match(src, /displayFileName\(/, rel);
  }
  assert.doesNotMatch(read('components/shared/SubmissionFileList.tsx'), /\n\s*download\n/);
});
