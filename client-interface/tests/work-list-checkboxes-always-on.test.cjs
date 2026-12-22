/**
 * In Clan Review a mentor had to press "Select" before any tick box showed,
 * then find "Select all" in the bar that opened. The tick boxes are now always
 * there on the rows that can be picked, "select all" sits in the header, and
 * the bulk actions appear once something is picked.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'components/mentor/TodayTimeline.tsx'), 'utf8');

test('there is no Select mode to switch on first', () => {
  assert.doesNotMatch(source, /setSelecting/);
  assert.doesNotMatch(source, /'Done' : 'Select'/);
});

test('a row that can be picked always shows its tick box', () => {
  assert.match(source, /if \(!selectableIds\.has\(t\.id\)\)/);
  assert.match(source, /if \(!approvableIds\.has\(p\.submissionId\)\)/);
});

test('the header has one select-all box, half-ticked when some are picked', () => {
  const box = source.match(/aria-label="Select all work"[\s\S]{0,400}/);
  assert.ok(box, 'a select-all checkbox labelled "Select all work" in the header');
  assert.equal((source.match(/indeterminate/g) || []).length, 1, 'only one select-all box');
});

test('the bulk actions show once something is picked, not before', () => {
  assert.match(source, /pickedCount > 0 && \(\s*<BulkBar/);
});

test('the bulk actions float at the bottom of the screen, so they stay in reach while scrolling', () => {
  const bar = source.slice(source.indexOf('function BulkBar'));
  assert.match(bar, /createPortal\(/, 'the bar is portalled out of the list');
  assert.match(bar, /document\.body/);
  assert.match(bar, /fixed inset-x-0 bottom-20/, 'pinned to the bottom of the viewport');
  assert.match(bar, /role="toolbar"/);
});

test('the floating bar can select everything, since the header box may be scrolled away', () => {
  const bar = source.slice(source.indexOf('function BulkBar'));
  assert.match(bar, /!allChosen && \(/);
  assert.match(bar, /Select all \{total\}/);
});

test('the list keeps room at its end so the floating bar never hides the last row', () => {
  assert.match(source, /pickedCount > 0 && <div className="h-20 max-lg:h-36" aria-hidden \/>/);
});
