/**
 * Narrowing a list of clans: one set of filters for every "which clan?" screen.
 *
 * A programme can have dozens of clans, and the question is rarely "all of
 * them" — it is "the active standing clans for girls at beginner level", or
 * "the one Kashif leads". So: a search over name, lead and levels, and a facet
 * for each thing that tells clans apart. Pure, so it is tested on its own.
 */
import { isTaking, type ClanCardData } from './suggest';

export type Availability = 'all' | 'taking' | 'not';
export type KindFacet = 'all' | 'cohort' | 'standing';
export type AudienceFacet = 'all' | 'female' | 'male' | 'mixed';
export type StateFacet = 'all' | 'active' | 'inactive' | 'finished';

export interface ClanFilters {
  q: string;
  availability: Availability;
  kind: KindFacet;
  audience: AudienceFacet;
  /** A level name, or '' for any. */
  level: string;
  state: StateFacet;
}

export const NO_FILTERS: ClanFilters = { q: '', availability: 'all', kind: 'all', audience: 'all', level: '', state: 'all' };

/** Where a picker of destinations starts: the clans that are running. One click widens it. */
export const ACTIVE_ONLY: ClanFilters = { ...NO_FILTERS, state: 'active' };

export type FacetKey = Exclude<keyof ClanFilters, 'q'>;

type Clan = ClanCardData & { frozen?: boolean };

export const kindOf = (c: Clan): Exclude<KindFacet, 'all'> => (c.kind === 'standing' ? 'standing' : 'cohort');
export const audienceOf = (c: Clan): Exclude<AudienceFacet, 'all'> => (c.audience === 'female' ? 'female' : c.audience === 'male' ? 'male' : 'mixed');
/** A finished programme's clan first, then one not running, else active. */
export const stateOf = (c: Clan): Exclude<StateFacet, 'all'> => (c.frozen ? 'finished' : c.inactive ? 'inactive' : 'active');

/**
 * Does this clan pass every filter except `skip`? `taking` decides
 * availability, so a screen can count a clan it has left out as not taking.
 */
export function matches(c: Clan, f: ClanFilters, { skip, taking = isTaking }: { skip?: FacetKey; taking?: (c: Clan) => boolean } = {}): boolean {
  if (skip !== 'availability' && f.availability !== 'all' && (f.availability === 'taking') !== taking(c)) return false;
  if (skip !== 'kind' && f.kind !== 'all' && kindOf(c) !== f.kind) return false;
  if (skip !== 'audience' && f.audience !== 'all' && audienceOf(c) !== f.audience) return false;
  if (skip !== 'level' && f.level && !(c.levels ?? []).includes(f.level)) return false;
  if (skip !== 'state' && f.state !== 'all' && stateOf(c) !== f.state) return false;
  const needle = f.q.trim().toLowerCase();
  if (needle) {
    const hay = `${c.name} ${c.lead?.name || ''} ${(c.levels ?? []).join(' ')} ${c.programName || ''}`.toLowerCase();
    if (!needle.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

export function filterClans<T extends Clan>(clans: readonly T[], f: ClanFilters, opts: { taking?: (c: Clan) => boolean } = {}): T[] {
  return clans.filter((c) => matches(c, f, opts));
}

/**
 * How many clans each option of a facet would show, given every OTHER filter —
 * so picking "Standing" shows how many standing clans are active, and so on.
 */
export function facetCounts(clans: readonly Clan[], f: ClanFilters, facet: FacetKey, opts: { taking?: (c: Clan) => boolean } = {}): Record<string, number> {
  const taking = opts.taking ?? isTaking;
  const out: Record<string, number> = { all: 0 };
  for (const c of clans) {
    if (!matches(c, f, { skip: facet, taking })) continue;
    out.all += 1;
    const keys = facet === 'availability' ? [taking(c) ? 'taking' : 'not']
      : facet === 'kind' ? [kindOf(c)]
        : facet === 'audience' ? [audienceOf(c)]
          : facet === 'state' ? [stateOf(c)]
            : (c.levels ?? []);
    for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/** Levels the clans are for, in a sensible order. */
export function levelsIn(clans: readonly Clan[]): string[] {
  const order = ['beginner', 'intermediate', 'advanced'];
  const all = new Set<string>();
  for (const c of clans) for (const l of c.levels ?? []) all.add(l);
  return Array.from(all).sort((a, b) => {
    const ia = order.indexOf(a.toLowerCase()); const ib = order.indexOf(b.toLowerCase());
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
}

export const activeFilterCount = (f: ClanFilters): number =>
  (f.availability !== 'all' ? 1 : 0) + (f.kind !== 'all' ? 1 : 0) + (f.audience !== 'all' ? 1 : 0)
  + (f.level ? 1 : 0) + (f.state !== 'all' ? 1 : 0) + (f.q.trim() ? 1 : 0);
