/**
 * A mentor assigning a task had to type the title every time, even after
 * picking an interview kit, a quiz or a course that already has a name. The
 * drawer now suggests the title from what was picked and follows later picks,
 * until the mentor writes their own title. The rule lives in one
 * dependency-free module, and the drawer uses it instead of a copy per type.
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
    exports, module: { exports },
    require: (id) => { throw new Error(`lib/tasks/suggested-title must stay dependency-free (asked for ${id})`); },
  });
  return exports;
}

const t = compile('lib/tasks/suggested-title.ts');
const KIT = 'Full Stack Interview (1–1.5 Years) , React, JavaScript, Node.js';

test('an interview takes the name of the kit picked for it', () => {
  assert.equal(t.suggestTaskTitle({ type: 'interview', interviewKit: KIT }), KIT);
});

test('a quiz and a course take the name of what was picked', () => {
  assert.equal(t.suggestTaskTitle({ type: 'quiz', quiz: 'JavaScript basics' }), 'JavaScript basics');
  assert.equal(t.suggestTaskTitle({ type: 'course', course: 'React from zero' }), 'React from zero');
});

test('a group discussion and a talk keep the wording the drawer already used', () => {
  assert.equal(t.suggestTaskTitle({ type: 'group_discussion', discussion: 'Code review etiquette' }), 'Discuss: Code review etiquette');
  assert.equal(t.suggestTaskTitle({ type: 'talk', talks: ['Talk A', 'Talk B'], playlist: 'Career week' }), 'Watch: Career week');
  assert.equal(t.suggestTaskTitle({ type: 'talk', talks: ['Talk A', 'Talk B'] }), 'Watch: Talk A');
});

test('open source names the organisations picked', () => {
  assert.equal(t.suggestTaskTitle({ type: 'open_source', openSourceOrgs: ['Mozilla'] }), 'Contribute to Mozilla');
  assert.equal(t.suggestTaskTitle({ type: 'open_source', openSourceOrgs: ['Mozilla', 'Django'] }), 'Contribute to Mozilla and Django');
  assert.equal(t.suggestTaskTitle({ type: 'open_source', openSourceOrgs: ['Mozilla', 'Django', 'Rust'] }), 'Contribute to Mozilla and 2 more');
});

test('nothing is suggested until something with a name is picked', () => {
  assert.equal(t.suggestTaskTitle({ type: 'assignment' }), '');
  assert.equal(t.suggestTaskTitle({ type: 'interview', interviewKit: null }), '');
  assert.equal(t.suggestTaskTitle({ type: 'talk', talks: [], playlist: 'Career week' }), '');
  assert.equal(t.suggestTaskTitle({ type: 'open_source', openSourceOrgs: [] }), '');
  assert.equal(t.suggestTaskTitle({ type: 'quiz', quiz: '   ' }), '');
});

test('a name picked for another type is not used', () => {
  assert.equal(t.suggestTaskTitle({ type: 'assignment', interviewKit: KIT, quiz: 'JavaScript basics' }), '');
  assert.equal(t.suggestTaskTitle({ type: 'quiz', interviewKit: KIT }), '');
});

test('an empty title, or one still showing the last suggestion, follows the new one', () => {
  assert.equal(t.followSuggestedTitle('', '', KIT), KIT);
  assert.equal(t.followSuggestedTitle(KIT, KIT, 'Other kit'), 'Other kit');
  // Switching to a type with nothing picked clears a title that was only a suggestion.
  assert.equal(t.followSuggestedTitle(KIT, KIT, ''), '');
});

test('a title the mentor wrote is never replaced', () => {
  assert.equal(t.followSuggestedTitle('My own interview', KIT, 'Other kit'), 'My own interview');
  assert.equal(t.followSuggestedTitle('My own interview', KIT, ''), 'My own interview');
  // A restored draft's title is kept when the kits finish loading.
  assert.equal(t.followSuggestedTitle('Week 3 interview', '', KIT), 'Week 3 interview');
});

test('a title cleared by hand picks the suggestion up again', () => {
  assert.equal(t.followSuggestedTitle('   ', 'Old kit', KIT), KIT);
});

test('the drawer uses the shared rule and no longer sets the title per type', () => {
  const drawer = read('components/mentor/AssignTaskDrawer.tsx');
  assert.match(drawer, /from '@\/lib\/tasks\/suggested-title'/);
  assert.match(drawer, /suggestTaskTitle\(/);
  assert.match(drawer, /followSuggestedTitle\(/);
  assert.doesNotMatch(drawer, /setTitle\(`(Discuss|Watch):/);
  assert.doesNotMatch(drawer, /setTitle\(picked\.title\)/);
});
