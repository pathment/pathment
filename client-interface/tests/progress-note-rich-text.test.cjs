/**
 * A task's progress note is written and read as rich text.
 *
 * It was a plain <textarea> shown with whitespace-pre-wrap, so formatting a
 * mentee pasted ("**Code changes:**") showed as raw asterisks, to them and to
 * their mentor. Both timelines now use the shared editor and reader; old
 * plain-text notes render through the same reader (markdown-lite → HTML).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

test('the mentee writes the note in the rich text editor', () => {
  const src = read('components/shared/TaskProgressTimeline.tsx');
  assert.doesNotMatch(src, /<textarea/);
  assert.equal((src.match(/<RichTextEditor/g) || []).length, 2, 'today and a missed day');
  // An empty editor is "<p></p>": blank is judged on text, not on the string.
  assert.match(src, /isBlankHtml\(note\)/);
  assert.match(src, /cleanHtml\(note\)/);
});

test('notes are shown through the safe reader, to the mentee and to the mentor', () => {
  for (const rel of ['components/shared/TaskProgressTimeline.tsx', 'components/mentor/TaskProgressTimeline.tsx']) {
    const src = read(rel);
    assert.match(src, /<RichTextReader content=\{[^}]*\.note\}/, rel);
    assert.doesNotMatch(src, /whitespace-pre-wrap">\{[^}]*\.note\}/, rel);
  }
  // A tooltip cannot hold markup.
  assert.match(read('components/mentor/TaskProgressTimeline.tsx'), /stripHtml\(d\.entry\.note\)/);
});

test('the server limits what was written, not the markup around it', () => {
  const src = read('../server/src/services/taskProgressService.js');
  const helper = src.match(/const noteText = ([\s\S]*?\.trim\(\));/);
  assert.ok(helper, 'noteText helper');
  const noteText = eval(helper[1]);
  assert.equal(noteText('<p></p>'), '');
  assert.equal(noteText('<p><strong>Code</strong> done</p>'), 'Code done');
  assert.match(src, /written\.length > MAX_NOTE_LENGTH/);
});
