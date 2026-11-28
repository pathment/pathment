'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Avatar, type AvatarSize } from './Avatar';
import type { SelectOption } from './SelectMenu';

/**
 * The one way to show a person.
 *
 * A person is never just a name. Two mentors called Muhammad are indis-
 * tinguishable in a list of bare names, which is exactly what the lead-mentor
 * dropdown used to be, so `<Person>` and `personOptions()` always render the
 * same three things: the photo, the name, and one line of detail that tells
 * two people of the same name apart (the email, unless the caller knows
 * something better).
 *
 * `Avatar` stays the photo primitive. This sits on top of it and owns the
 * layout, so "avatar + name + email" is written once rather than in the forty
 * places that used to hand-roll it.
 */

/**
 * Whatever shape the API happened to return.
 *
 * The server is not consistent here and this is the cheapest place to absorb
 * that: some endpoints send `name`, others `firstName`/`lastName`; the photo
 * is `profilePictureUrl` on users and `avatarUrl` on the lighter summaries.
 * Every caller would otherwise write the same two fallbacks by hand, and the
 * ones that forgot are why avatars silently went missing on some screens.
 */
export interface PersonLike {
  id?: string | null;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  profilePictureUrl?: string | null;
  avatarUrl?: string | null;
}

/** "First Last", or `name`, or the email, or '' — in that order. */
export function personName(p: PersonLike | null | undefined): string {
  if (!p) return '';
  const joined = `${p.firstName || ''} ${p.lastName || ''}`.trim();
  return joined || (p.name || '').trim() || (p.email || '').trim();
}

/** The profile photo under either of the two names the API uses for it. */
export function personPhoto(p: PersonLike | null | undefined): string | null {
  return p?.profilePictureUrl || p?.avatarUrl || null;
}

export interface PersonProps {
  person: PersonLike | null | undefined;
  size?: AvatarSize;
  /**
   * The detail line under the name. Defaults to the email; pass something
   * more useful when you have it (a role, a clan), or `null` for none.
   */
  secondary?: ReactNode | null;
  /** A third, quieter line — a status, a level, a date. */
  tertiary?: ReactNode;
  /** Pinned to the right of the row: a badge, a count, an action. */
  meta?: ReactNode;
  /** Makes the photo and the name a link to the person's page. */
  href?: string;
  /** Just the circle, no text. */
  avatarOnly?: boolean;
  /** Shown when there is no name at all — an invited candidate, say. */
  fallback?: string;
  className?: string;
}

const GAP: Record<AvatarSize, string> = {
  xs: 'gap-2', sm: 'gap-2.5', md: 'gap-3', lg: 'gap-3.5', xl: 'gap-4',
};
const NAME_TEXT: Record<AvatarSize, string> = {
  xs: 'text-xs', sm: 'text-sm', md: 'text-sm', lg: 'text-base', xl: 'text-lg',
};

export function Person({
  person, size = 'sm', secondary, tertiary, meta, href, avatarOnly = false,
  fallback = 'Unnamed', className = '',
}: PersonProps) {
  const name = personName(person) || fallback;
  const photo = personPhoto(person);
  const detail = secondary === undefined ? person?.email || null : secondary;

  if (avatarOnly) return <Avatar name={name} src={photo} size={size} href={href} />;

  const nameEl = href ? (
    <Link
      href={href}
      // Inside a clickable row, going to the profile should not also fire the
      // row's own onClick.
      onClick={(e) => e.stopPropagation()}
      className="block truncate font-medium text-foreground hover:text-brand-700 hover:underline focus:outline-none focus:ring-2 focus:ring-brand-400 rounded-sm"
    >
      {name}
    </Link>
  ) : (
    <span className="block truncate font-medium text-foreground">{name}</span>
  );

  return (
    <div className={`flex min-w-0 items-center ${GAP[size]} ${className}`}>
      <Avatar name={name} src={photo} size={size} href={href} />
      <div className={`min-w-0 flex-1 ${NAME_TEXT[size]}`}>
        {nameEl}
        {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
        {tertiary && <span className="block truncate text-xs text-muted-foreground/80">{tertiary}</span>}
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}

/**
 * The same person, as options for `SelectMenu` — photo, name, detail line,
 * and the search box that menu already gives any list of more than eight.
 *
 * Use this for every dropdown of people. A `<select>` of names cannot show a
 * photo, cannot be searched, and truncates unpredictably; this is the one
 * replacement so no screen has to decide for itself.
 */
export function personOptions(
  people: PersonLike[] | null | undefined,
  opts: {
    /** A first option meaning "nobody", e.g. 'Choose later'. Its value is ''. */
    empty?: string;
    /** Overrides the detail line. Return undefined to leave it off one row. */
    description?: (p: PersonLike) => string | undefined;
    /** Small muted text at the right of the row. */
    meta?: (p: PersonLike) => string | undefined;
    /** Section heading, so the list can be grouped by role or clan. */
    group?: (p: PersonLike) => string | undefined;
  } = {},
): SelectOption[] {
  const rows = (people || [])
    .filter((p) => p && p.id)
    .map((p) => ({
      value: String(p.id),
      label: personName(p) || p.email || 'Unnamed',
      description: opts.description ? opts.description(p) : p.email || undefined,
      meta: opts.meta?.(p),
      group: opts.group?.(p),
      icon: <Avatar name={personName(p)} src={personPhoto(p)} size="xs" />,
    }));
  return opts.empty ? [{ value: '', label: opts.empty }, ...rows] : rows;
}
