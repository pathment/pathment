# Showing a person

A person is never just a name. Wherever the product shows one — a list, a table, a
drawer, a dropdown — it shows the same three things:

1. the **profile photo**, falling back to initials;
2. the **name**;
3. **one line of detail** that tells two people of the same name apart (the email,
   unless the screen knows something better).

This exists because it kept not happening. The lead-mentor dropdown on the selection
rounds screen was a native `<select>` of bare names, and a workspace with three mentors
called Muhammad was a guess; and a second avatar component had grown up beside the
shared one, so neighbouring screens drew the same person two different ways.

## The three pieces

| Piece | File | Use it for |
| --- | --- | --- |
| `Avatar` | `client-interface/components/shared/Avatar.tsx` | the circle alone: photo, initials fallback, optional link |
| `Person` | `client-interface/components/shared/Person.tsx` | showing a person: avatar + name + detail line (+ `meta`, `tertiary`) |
| `personOptions` | same file | choosing a person: `SelectOption[]` for `SelectMenu`, with the photo as the row icon |

All three are re-exported from `@/components/shared`.

```tsx
import { Person, personOptions, SelectMenu } from '@/components/shared';

// Showing one.
<Person person={row.mentee} href={`/admin/mentees/${row.mentee.id}`} size="md" />

// Showing one with something better than the email on the second line.
<Person person={mentor} secondary={mentor.clanName} meta={<Chip>Lead</Chip>} />

// Choosing one. SelectMenu adds the search box on its own past eight rows.
<SelectMenu
  value={leadMentorId}
  onChange={setLeadMentorId}
  options={personOptions(mentors, { empty: 'Choose later' })}
  onSearch={setMentorSearch}   // only when the list is paged server-side
  ariaLabel="Lead mentor"
/>
```

## Rules

- **Never pick a person from a native `<select>`.** It cannot show a photo, cannot be
  searched, and truncates unpredictably. Use `SelectMenu` + `personOptions`.
- **Never hand-roll avatar + name + email.** That block is `Person`. If the layout you
  need is not expressible with `secondary` / `tertiary` / `meta`, add the prop to
  `Person` rather than writing the block again.
- **Never add a second avatar component.** There was one (`AvatarWithInitials`); it is
  deleted, and `client-interface/tests/one-way-to-show-a-person.test.cjs` fails if it
  comes back.
- **A person payload carries the photo.** `PersonLike` reads both spellings the API
  uses — `profilePictureUrl` on users, `avatarUrl` on the lighter summaries — so no
  caller has to remember which endpoint sends which. When you add an endpoint that
  returns people, send one of them; a list of `{name, email}` renders as initials for
  everybody.
- **Paged directories need a limit and a search.** `mentorApi.getAll()` with no
  arguments returns its first twenty, which silently hid every mentor after the
  twentieth from the only screen that picks one. Ask for a real page size and pass
  `onSearch` so the menu's search box reaches the server.

## What is not converted yet

The screens that already show a photo, a name and an email, but hand-roll the layout,
still do: `RecipientRosterTable`, `AdminMenteeProfile`, `CandidateReview`,
`app/mentor/clan-team`, and a handful more. They look right; they are just duplicated.
Convert one when you are next in it. Nothing new should join them.
