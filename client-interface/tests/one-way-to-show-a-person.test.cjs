const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/**
 * One way to show a person.
 *
 * A person is a photo, a name and one line that tells two people of the same
 * name apart. The lead-mentor dropdown was a native `<select>` of bare names,
 * which in a workspace with three mentors called Muhammad is a guess; and a
 * second avatar component had grown beside the shared one, so "show a person"
 * was rendered two different ways on neighbouring screens.
 *
 * These pin what replaced that: `Person` for showing one, `personOptions` for
 * choosing one, and no second implementation of either.
 */

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const PERSON = 'components/shared/Person.tsx';

test('Person renders the photo, the name and a detail line', () => {
  const source = read(PERSON);

  // The photo comes from the shared Avatar — not a second <img> block.
  assert.match(source, /from '\.\/Avatar'/);
  assert.ok(!/<img\b/.test(source), 'Person renders its own <img> instead of using Avatar');

  // Both spellings the API uses for a photo are absorbed here, so no caller
  // has to remember which endpoint sends which.
  assert.match(source, /profilePictureUrl \|\| p\?\.avatarUrl/);

  // The detail line defaults to the email and is only absent when a caller
  // deliberately passes null.
  assert.match(source, /secondary === undefined \? person\?\.email \|\| null : secondary/);
});

test('personOptions gives every person dropdown a photo and a detail line', () => {
  const source = read(PERSON);
  assert.match(source, /export function personOptions/);
  assert.match(source, /icon: <Avatar/);
  assert.match(source, /description: opts\.description \? opts\.description\(p\) : p\.email \|\| undefined/);
});

test('the old second avatar component is gone', () => {
  assert.ok(
    !fs.existsSync(path.join(root, 'components/admin/ui/AvatarWithInitials.tsx')),
    'AvatarWithInitials is back — there is one avatar, and Person owns the layout around it',
  );
  const index = read('components/admin/ui/index.ts');
  assert.ok(!/AvatarWithInitials/.test(index), 'admin/ui still exports AvatarWithInitials');
});

test('no person is chosen from a list of bare names', () => {
  // The screens that pick a mentor. A native <select> cannot show a photo and
  // cannot be searched, so each of these goes through SelectMenu instead.
  for (const file of ['app/admin/pools/page.tsx', 'app/admin/clans/page.tsx']) {
    const source = read(file);
    assert.ok(
      // Lowercase on purpose: `<select` is the native element, `<SelectMenu` is ours.
      !/<select[\s\S]{0,200}?lead(MentorId)?/.test(source),
      `${file} picks a lead mentor from a native <select>`,
    );
    assert.match(source, /personOptions\(/, `${file} builds its own person options`);
  }
});

test('a candidate row carries the photo it needs to show one', () => {
  // The round screens show people the server sends as {name, email}. The photo
  // has to travel with them or the avatar is initials for everybody.
  assert.match(read('lib/services/round-api.ts'), /RoundCandidate \{[\s\S]*?avatarUrl\?: string \| null;/);
  assert.match(read('lib/services/pool-api.ts'), /ScoreRow \{[\s\S]*?avatarUrl\?: string \| null;/);

  assert.match(read('components/admin/pools/SelectionTab.tsx'), /<Person\b/,
    'the Selection screen no longer shows candidates with Person');

  /*
   * The roster is a row of faces now, the way clan review is, so the photo
   * comes through `RoundFace` rather than a `Person` row. Either way it is the
   * shared Avatar and the candidate's own `avatarUrl` — what must never come
   * back is a hand-rolled <img> or initials-only.
   */
  const face = read('components/admin/rounds/RoundFace.tsx');
  assert.match(face, /<Avatar\b/, 'RoundFace does not use the shared Avatar');
  assert.match(face, /candidate\.avatarUrl/, 'RoundFace ignores the candidate photo');
  assert.ok(!/<img\b/.test(face), 'RoundFace rolls its own <img>');
});
