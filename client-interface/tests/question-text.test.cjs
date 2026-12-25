const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', ts.transpileModule(read('lib/assessments/prompt.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(mod, mod.exports);
const { promptParts, inlineParts, promptPlain, docToPrompt, promptToHtml } = mod.exports;
const kinds = (s) => promptParts(s).map((p) => p.kind);

const t = (text, ...marks) => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const li = (...content) => ({ type: 'listItem', content });

test('a list right after its lead-in is a list, and what follows is prose again', () => {
  const parts = promptParts('In your answer, say:\n1. What it does.\n2. Which part you did.\n\nAnswer in English.');
  assert.deepEqual(parts.map((x) => x.kind), ['text', 'list', 'text']);
  assert.deepEqual(parts[1].items, ['What it does.', 'Which part you did.']);
  assert.equal(parts[1].ordered, true);
  assert.deepEqual(promptParts('It receives:\n- records: a list of [name, minutes].\n- minimum: the total.')[1].items.length, 2);
});

test('an example under its own lead-in is code', () => {
  assert.deepEqual(kinds('Example:\nrecords = [["Sara", 30]]\nminimum = 60\nResult: ["Sara"]'), ['text', 'code']);
});

test('fenced code is kept exactly, blank lines and list marks included', () => {
  const [part, ...rest] = promptParts('```\nfor x in y:\n\n    - a\n1. b.\n```');
  assert.equal(rest.length, 0);
  assert.deepEqual([part.kind, part.text], ['code', 'for x in y:\n\n    - a\n1. b.']);
});

test('numbers carry on after something in between, and separate points join up', () => {
  assert.equal(promptParts('1. a\n2. b\n\nA sentence here.\n\n3. c')[2].start, 3);
  assert.deepEqual(kinds('1. One.\n\n2. Two.'), ['list']);
});

test('names with underscores and sums with stars are left alone', () => {
  assert.deepEqual(inlineParts('call save_free_seats then 2 ** 3 ** 4 and 2**3**4').map((x) => x.kind), ['text']);
  assert.deepEqual(inlineParts('Give **one** `input` now').map((x) => x.kind), ['text', 'bold', 'text', 'code', 'text']);
  assert.equal(promptPlain('Give **one**:\n1. `a`\n2. b'), 'Give one: a b');
});

test('what the editor holds is what applicants see', () => {
  const doc = { type: 'doc', content: [
    p(t('Say '), t('one ', 'bold'), t('thing about '), t('x', 'code')),
    { type: 'orderedList', attrs: { start: 1 }, content: [li(p(t('First'))), li(p(t('Second')))] },
    { type: 'bulletList', content: [li(p(t('Point')))] },
    { type: 'codeBlock', content: [t('if a < b:\n    go()')] },
    p(), p(t('End.')),
  ] };
  const text = docToPrompt(doc);
  assert.equal(text, 'Say **one** thing about `x`\n\n1. First\n2. Second\n\n- Point\n\n```\nif a < b:\n    go()\n```\n\nEnd.');
  assert.deepEqual(kinds(text), ['text', 'list', 'list', 'code', 'text']);
  assert.match(promptToHtml(text), /<strong>one<\/strong>.*<ol start="1"><li><p>First.*<pre><code>if a &lt; b:/s);
  assert.equal(docToPrompt({ type: 'doc', content: [p()] }), '', 'an empty editor must still count as no question');
});

test('markup typed into a question is shown, never run', () => {
  assert.doesNotMatch(promptToHtml('Fix <img src=x onerror=alert(1)> here please'), /<img/);
  assert.doesNotMatch(read('components/shared/QuestionText.tsx'), /dangerouslySetInnerHTML/);
});

test('questions are written and shown through the same pair everywhere', () => {
  assert.match(read('components/admin/AssessmentDrawer.tsx'), /<QuestionTextEditor value=\{q\.prompt\}/);
  for (const f of ['components/apply/AssessmentRunner.tsx', 'components/admin/AssessmentPreview.tsx', 'components/admin/AiScoringPreflight.tsx', 'components/admin/SubmissionReview.tsx']) assert.match(read(f), /<QuestionText prompt=\{q\.prompt\}/, f);
});

test('typing a spoken answer is a button beside Start recording', () => {
  assert.match(read('components/proctoring/VideoAnswer.tsx'), /\{onType && \(\s*<button[^]*?Type my answer instead/);
  assert.match(read('components/apply/AssessmentRunner.tsx'), /onType=\{typedAllowed\(q\)/);
});
