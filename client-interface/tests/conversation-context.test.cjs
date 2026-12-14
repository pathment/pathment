/**
 * A direct message says where it comes from: the other person's clan and
 * programme in the chat header and the conversation list, as the reader may
 * see them. The words for each case live in lib/utils/conversation-context.ts.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(file) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
}
const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const { describeConversationContext, headerLine, rowLine } = load(path.resolve(__dirname, '../lib/utils/conversation-context.ts'));

const clan = (overrides = {}) => ({
  id: 'c', name: 'Alpha', kind: 'cohort', isOpenPool: false, finished: false, paused: false,
  role: 'mentee', programId: 'p', programName: 'Full Stack 2026', ...overrides,
});
const ctx = (primary, others = []) => ({ state: 'clan', clan: primary, others });

test('one clan: clan and programme', () => {
  const d = describeConversationContext(ctx(clan()));
  assert.equal(headerLine(d.primary), 'Alpha · Full Stack 2026');
  assert.equal(d.primary.kind, 'Cohort');
  assert.equal(d.others.length, 0);
  assert.equal(d.summary, 'In Alpha');
});

test('a finished cohort behind a standing clan', () => {
  const d = describeConversationContext(ctx(
    clan({ name: 'Night Owls', kind: 'standing' }),
    [clan({ finished: true })],
  ));
  assert.equal(d.primary.kind, 'Standing clan');
  assert.equal(d.primary.tone, 'brand');
  assert.equal(d.others[0].kind, 'Finished cohort');
  assert.equal(d.others[0].tone, 'muted');
  assert.equal(d.summary, 'In Night Owls, and 1 more');
});

test('Open pool only: not placed yet', () => {
  const d = describeConversationContext(ctx(clan({ name: 'open pool', kind: 'pool', isOpenPool: true })));
  assert.equal(d.primary.name, 'Open pool');
  assert.equal(d.primary.kind, 'Not placed in a clan yet');
  assert.equal(d.primary.tone, 'muted');
  assert.equal(headerLine(d.primary), 'Open pool');
});

test('a selection round stands out', () => {
  const d = describeConversationContext(ctx(clan({ name: 'Round 3', kind: 'pool' })));
  assert.equal(d.primary.kind, 'Selection round');
  assert.equal(d.primary.tone, 'amber');
  assert.equal(headerLine(d.primary), 'Round 3 · Full Stack 2026');
});

test('no clan, for an admin of everything and of some programmes', () => {
  assert.equal(describeConversationContext({ state: 'none', scope: 'workspace', clan: null, others: [] }).primary.name, 'No clan yet');
  assert.equal(describeConversationContext({ state: 'none', scope: 'programs', clan: null, others: [] }).primary.name, 'No clan in your programs');
});

test('a mentor sender reads as their seat', () => {
  const d = describeConversationContext(ctx(clan({ role: 'co_mentor' })));
  assert.equal(headerLine(d.primary), 'Co-mentor, Alpha · Full Stack 2026');
  assert.equal(d.summary, 'Co-mentor in Alpha');
  assert.equal(rowLine(d.primary), 'Co-mentor, Alpha');
});

test('paused is said, and dimmed', () => {
  const d = describeConversationContext(ctx(clan({ paused: true })));
  assert.equal(d.primary.paused, true);
  assert.equal(d.primary.tone, 'muted');
});

test('nothing at all when the reader may see no clan, or for a group chat', () => {
  assert.equal(describeConversationContext({ state: 'hidden', clan: null, others: [] }), null);
  assert.equal(describeConversationContext(null), null);
});

test('no long dashes in any of the words', () => {
  for (const file of ['lib/utils/conversation-context.ts', 'components/shared/messages/ConversationContextLabel.tsx']) {
    assert.ok(!read(file).includes('—'), file);
  }
});

test('the header and the list both show it', () => {
  assert.match(read('components/shared/messages/ChatWindow.tsx'), /<ConversationContextLabel[\s\S]*variant="header"/);
  assert.match(read('components/shared/messages/ConversationList.tsx'), /<ConversationContextLabel context=\{conversation\.context\} variant="row"/);
  assert.doesNotMatch(read('components/shared/messages/ConversationContextLabel.tsx'), /indigo-/);
});
