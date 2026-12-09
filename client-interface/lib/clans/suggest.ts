/**
 * What every "which clan?" screen says about a clan.
 *
 * Intake assignment, round placement, the handover pool and a clan change all
 * show the same card for a clan, built on the server by clanBoard and ranked
 * by clanSuggest. This is the client half: the words, the numbers and the order,
 * kept dependency-free so it is tested on its own and shared by
 * components/shared/clan-suggest.
 */

export type Audience = 'female' | 'male' | null;
export type AudienceSource = 'set' | 'mentees' | 'lead' | null;

/** How a clan fits one person. null = not considered (no data, or the rule is off). */
export interface ClanFit {
  level: 'match' | 'open' | 'other' | null;
  gender: 'match' | 'mixed' | 'lean' | 'other' | 'unknown' | null;
  country: 'match' | 'open' | 'other' | null;
}

/** The shared clan card. Every field past the first few is optional so older responses still fit. */
export interface ClanCardData {
  id: string;
  name: string;
  status?: string | null;
  inactive?: boolean;
  kind?: string | null;
  avatarUrl?: string | null;
  programId?: string | null;
  programName?: string | null;
  lead?: { id: string; name: string | null; gender?: string | null } | null;
  hasLead?: boolean;
  levels?: string[];
  countries?: string[];
  audience?: Audience;
  audienceSource?: AudienceSource;
  genders?: { female: number; male: number; unknown: number };
  active: number;
  paused: number;
  seated: number;
  cap: number | null;
  room?: number | null;
  full?: boolean;
  reviewWeeks?: number;
  lastReviewAt?: string | null;
  activity?: 'regular' | 'irregular' | 'none';
  /** Why this clan cannot take anybody in this flow. Shown, never suggested. */
  problem?: string | null;
}

export function audienceLabel(a: Audience | undefined): 'Girls' | 'Boys' | 'Mixed' {
  return a === 'female' ? 'Girls' : a === 'male' ? 'Boys' : 'Mixed';
}

/** Where "who it is for" came from — the tooltip on the chip. */
export function audienceHint(source: AudienceSource | undefined): string {
  if (source === 'set') return 'Set by an admin on the clan';
  if (source === 'mentees') return 'Read from its mentees: nearly all of them are this gender';
  if (source === 'lead') return 'Only a hint, from its lead mentor — it still takes anyone';
  return 'Takes anyone';
}

/*
 * Who a clan is for is stored as a reserved tag, so it needs no schema change.
 * Keep these lists in step with server/src/services/clanSuggest.js.
 */
const FEMALE_TAGS = ['female', 'women', 'woman', 'girls', 'girl', 'ladies', 'sisters'];
const MALE_TAGS = ['male', 'men', 'man', 'boys', 'boy', 'gents', 'brothers'];
const isAudienceTag = (t: string) => {
  const s = t.trim().toLowerCase();
  return FEMALE_TAGS.includes(s) || MALE_TAGS.includes(s);
};

export function audienceFromTags(tags: readonly string[] | null | undefined): Audience {
  for (const raw of tags || []) {
    const t = String(raw || '').trim().toLowerCase();
    if (FEMALE_TAGS.includes(t)) return 'female';
    if (MALE_TAGS.includes(t)) return 'male';
  }
  return null;
}

/** The clan's tags with its audience set to `audience` (null = anyone); other tags untouched. */
export function setAudienceTags(tags: readonly string[] | null | undefined, audience: Audience): string[] {
  const rest = (tags || []).filter((t) => !isAudienceTag(String(t || '')));
  if (audience === 'female') return [...rest, 'girls'];
  if (audience === 'male') return [...rest, 'boys'];
  return rest;
}

/** "12 of 25 seats · 13 left", counting `planned` people about to land. */
export function seatsText(c: ClanCardData, planned = 0): string {
  const n = (c.seated || 0) + planned;
  if (!c.cap) return `${n} seated · no limit`;
  const left = c.cap - n;
  return `${n} of ${c.cap} seats · ${left > 0 ? `${left} left` : 'full'}`;
}

/** Can the system put somebody here on its own? */
export function isTaking(c: ClanCardData, planned = 0): boolean {
  if (c.inactive || c.problem || c.full) return false;
  return !c.cap || c.cap - (c.seated || 0) - planned > 0;
}

export interface BoardSummary {
  total: number;
  /** Active, no problem, room left. */
  taking: number;
  inactive: number;
  full: number;
  withProblem: number;
  /** Free seats in the clans taking people; null when one of them has no limit. */
  freeSeats: number | null;
  attending: number;
  paused: number;
  girls: number;
  boys: number;
  mixed: number;
  planned: number;
}

export function boardSummary(clans: readonly ClanCardData[], planned: Record<string, number> = {}): BoardSummary {
  let freeSeats: number | null = 0;
  const out: BoardSummary = {
    total: clans.length, taking: 0, inactive: 0, full: 0, withProblem: 0, freeSeats: 0,
    attending: 0, paused: 0, girls: 0, boys: 0, mixed: 0, planned: 0,
  };
  for (const c of clans) {
    const p = planned[c.id] || 0;
    out.planned += p;
    out.attending += c.active || 0;
    out.paused += c.paused || 0;
    if (c.audience === 'female') out.girls += 1;
    else if (c.audience === 'male') out.boys += 1;
    else out.mixed += 1;
    if (c.inactive) out.inactive += 1;
    else if (c.problem) out.withProblem += 1;
    else if (c.full) out.full += 1;
    if (isTaking(c)) {
      out.taking += 1;
      if (freeSeats !== null) freeSeats = c.cap ? freeSeats + Math.max(0, c.cap - (c.seated || 0) - p) : null;
    }
  }
  out.freeSeats = freeSeats;
  return out;
}

export type ChipTone = 'good' | 'ok' | 'warn' | 'bad';
export interface FitChip { key: string; label: string; tone: ChipTone }
const TONE_ORDER: Record<ChipTone, number> = { bad: 0, warn: 1, ok: 2, good: 3 };

/** The chips beside a clan for one person, worst first so a problem is never missed. */
export function fitChips(fit: ClanFit | null | undefined, clan: Pick<ClanCardData, 'audience'>): FitChip[] {
  if (!fit) return [];
  const chips: FitChip[] = [];
  if (fit.level === 'match') chips.push({ key: 'level', label: 'Their level', tone: 'good' });
  else if (fit.level === 'open') chips.push({ key: 'level', label: 'Any level', tone: 'ok' });
  else if (fit.level === 'other') chips.push({ key: 'level', label: 'Another level', tone: 'warn' });

  const word = `${audienceLabel(clan.audience)}' clan`;
  if (fit.gender === 'match') chips.push({ key: 'gender', label: word, tone: 'good' });
  else if (fit.gender === 'mixed') chips.push({ key: 'gender', label: 'Mixed', tone: 'ok' });
  else if (fit.gender === 'other') chips.push({ key: 'gender', label: word, tone: 'bad' });
  else if (fit.gender === 'lean') chips.push({ key: 'gender', label: `Lead is a ${clan.audience === 'female' ? 'woman' : 'man'}`, tone: 'warn' });
  else if (fit.gender === 'unknown') chips.push({ key: 'gender', label: `${word} · their gender unknown`, tone: 'warn' });

  if (fit.country === 'match') chips.push({ key: 'country', label: 'Their country', tone: 'good' });
  else if (fit.country === 'other') chips.push({ key: 'country', label: 'Another country', tone: 'warn' });

  return chips
    .map((c, i) => ({ c, i }))
    .sort((a, b) => TONE_ORDER[a.c.tone] - TONE_ORDER[b.c.tone] || a.i - b.i)
    .map(({ c }) => c);
}

/** For a picker: the suggestion first, then clans taking people (lightest first), then the rest. */
export function sortForPicking<T extends ClanCardData>(clans: readonly T[], suggestedId?: string | null): T[] {
  const rank = (c: T) => (c.id === suggestedId ? 0 : isTaking(c) ? 1 : 2);
  return [...clans].sort((a, b) => rank(a) - rank(b)
    || (rank(a) === 1 ? (a.active || 0) - (b.active || 0) : 0)
    || a.name.localeCompare(b.name));
}

/** People about to land in each clan, from a set of rows. */
export function plannedBy(rows: readonly { clanId: string | null | undefined }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) if (r.clanId) out[r.clanId] = (out[r.clanId] || 0) + 1;
  return out;
}
