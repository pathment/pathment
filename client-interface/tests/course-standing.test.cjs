/**
 * What a mentee already has of a course reads the same everywhere a course is
 * assigned, and decides who is asked about before it goes to them:
 *   - a finished course is never given again silently (asked, can be forced);
 *   - a whole course they still have open here, or one another organization
 *     holds on Edorax, cannot be given again (always skipped);
 *   - progress elsewhere is shown but never asks: it carries over.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function compile(relativePath) {
  const exports = {};
  const code = ts.transpileModule(read(relativePath), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports, module: { exports }, Date, Number,
    require: (id) => { throw new Error(`lib/courses/standing must stay dependency-free (asked for ${id})`); },
  });
  return exports;
}

const s = compile('lib/courses/standing.ts');
const plain = (v) => JSON.parse(JSON.stringify(v));
const st = (over) => ({ menteeId: 'm', state: 'none', where: null, canForce: true, ...over });

test('a finished course says where and when', () => {
  const here = s.standingLabel(st({ state: 'completed', where: 'this_workspace', completedAt: '2026-11-12T10:00:00Z' }));
  assert.equal(here.tone, 'success');
  assert.match(here.label, /^Completed .*2026$/);
  assert.match(s.standingLabel(st({ state: 'completed', where: 'other_workspace' })).label, /another workspace/);
  assert.match(s.standingLabel(st({ state: 'completed', where: 'edorax' })).label, /on Edorax/);
});

test('progress elsewhere is shown, and nothing is said for nothing', () => {
  assert.deepEqual(plain(s.standingLabel(st({ state: 'started', where: 'edorax', progress: 40 }))), { label: '40% done on Edorax', tone: 'info' });
  assert.equal(s.standingLabel(st({ state: 'none' })), null);
  assert.equal(s.standingLabel(undefined), null);
  assert.match(s.standingLabel(st({ state: 'assigned', where: 'this_workspace', progress: 25 })).label, /Already assigned · 25% done/);
});

test('who is asked about, who can be given it again, who is skipped', () => {
  const byId = {
    a: st({ state: 'none' }),
    b: st({ state: 'started', where: 'edorax', progress: 30 }),
    c: st({ state: 'completed', where: 'other_workspace' }),
    d: st({ state: 'completed', where: 'edorax', canForce: false }),
    e: st({ state: 'assigned', where: 'this_workspace', canForce: false }),
    f: st({ state: 'assigned', where: 'this_workspace', partial: true, canForce: false }),
  };
  const split = s.triage(['a', 'b', 'c', 'd', 'e', 'f', 'unchecked'], byId);
  assert.deepEqual(plain(split), { clear: ['a', 'b', 'f', 'unchecked'], repeat: ['c'], blocked: ['d', 'e'] });
});

test('the assign drawer asks before giving a course again, and sends force only when told to', () => {
  const drawer = read('components/mentor/AssignTaskDrawer.tsx');
  assert.match(drawer, /useCourseStanding\(/);
  assert.match(drawer, /triage\(targetIds, standing\)/);
  assert.match(drawer, /<CourseRepeatDialog/);
  assert.match(drawer, /opts\.force \? \{ force: true \}/);
  assert.match(drawer, /COURSE_ALREADY_COMPLETED/);
});
