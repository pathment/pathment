/**
 * A program's picture: one component shows it, one module holds its rules.
 * With no picture (every program, until somebody adds one) the tile shows the
 * program's initials, so it must always have something good to draw.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
function load(rel) {
  const source = ts.transpileModule(read(rel), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const p = load('lib/utils/program-picture.ts');

test('initials', () => {
  for (const [name, expected] of [
    ['Full Stack AI Engineering', 'FS'],
    ['Frontend', 'FR'],
    ['  data   science ', 'DS'],
    ['(Demo) MERN & Friends', 'DM'],
    ['& - !', ''],
    ['', ''],
    ['Élan Vital', 'ÉV'],
    ['X', 'X'],
  ]) assert.equal(p.programInitials(name), expected, name);
});

test('the same program always gets the same shade, and different ones vary', () => {
  assert.equal(p.programShade('Frontend'), p.programShade('Frontend'));
  const shades = new Set(['Frontend', 'Backend', 'Data', 'Mobile', 'Design', 'Cloud', 'AI', 'QA'].map(p.programShade));
  assert.ok(shades.size > 1);
  for (const s of shades) {
    assert.match(s, /brand-/);
    // White text sits on it, so never lighter than 600.
    for (const n of s.match(/brand-(\d+)/g)) assert.ok(Number(n.slice(6)) >= 600, s);
  }
});

test('a Cloudinary picture is asked for at twice its drawn size, others pass through', () => {
  const url = 'https://res.cloudinary.com/demo/image/upload/v1/pathment/program-pictures/a.jpg';
  assert.equal(p.programPictureSrc(url, 24),
    'https://res.cloudinary.com/demo/image/upload/c_fill,g_center,w_48,h_48,f_auto,q_auto/v1/pathment/program-pictures/a.jpg');
  assert.equal(p.programPictureSrc('https://example.test/a.jpg', 24), 'https://example.test/a.jpg');
  for (const none of [null, undefined, '']) assert.equal(p.programPictureSrc(none, 24), null);
});

test('limits match the server', () => {
  const server = fs.readFileSync(path.join(ROOT, '../server/src/services/programPictureService.js'), 'utf8');
  assert.equal(p.PICTURE_MAX_BYTES, 5 * 1024 * 1024);
  assert.equal(p.PICTURE_MIN_SIDE, 256);
  assert.match(server, /MAX_BYTES = 5 \* 1024 \* 1024/);
  assert.match(server, /MIN_SIDE = 256/);
  for (const key of ['type', 'size', 'failed']) assert.ok(server.includes(p.PICTURE_MESSAGES[key]), key);
});

test('the tile falls back when a picture will not load, and stays out of screen readers', () => {
  const src = read('components/shared/ProgramPicture.tsx');
  assert.match(src, /onError=/);
  assert.match(src, /aria-hidden/);
  assert.doesNotMatch(src, /indigo-/);
});

test('the cropper flattens transparency to white and checks the smallest size', () => {
  const src = read('components/shared/ImageCropUploader.tsx');
  assert.ok(src.indexOf('fillRect') > 0 && src.indexOf('fillRect') < src.indexOf('drawImage'),
    'JPEG has no transparency: without a white fill, a transparent logo is saved on black');
  assert.match(src, /minSide/);
});

test('only someone who may change it is offered the field', () => {
  const src = read('components/admin/EditProgramDrawer.tsx');
  assert.match(src, /program\.canEditPicture && \(\s*<ProgramPictureEditor/);
});

/** Every screen agreed for the picture. A new row belongs here when one is added. */
test('each agreed screen shows it', () => {
  for (const rel of [
    'app/admin/programs/[id]/page.tsx', 'app/admin/programs/list/page.tsx', 'app/admin/dashboard/page.tsx',
    'app/admin/cohorts/page.tsx', 'app/admin/enrollment/overview/page.tsx', 'app/admin/clans/page.tsx',
    'app/admin/invites/page.tsx', 'app/admin/certificates/page.tsx',
    'components/admin/AdminScopeFilter.tsx', 'components/shared/ProgramClanFilter.tsx',
    'app/mentor/programs/page.tsx', 'app/mentor/programs/[id]/page.tsx', 'app/mentor/mentees/[id]/page.tsx',
    'components/shared/messages/ConversationContextLabel.tsx',
    'app/mentee/dashboard/page.tsx', 'app/mentee/clan/page.tsx', 'app/mentee/tasks/page.tsx', 'app/mentee/certificates/page.tsx',
    'app/(auth)/register/page.tsx', 'app/(public)/clan/join/[token]/page.tsx',
    'app/(public)/programs/page.tsx', 'app/(public)/programs/[id]/page.tsx',
    'app/(public)/apply/[slug]/page.tsx', 'app/(public)/apply/status/[token]/page.tsx',
  ]) assert.match(read(rel), /<ProgramPicture\b/, rel);
});
