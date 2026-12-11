/**
 * Who goes where when a clan move has more than one destination.
 *
 * Move clans used to take one target clan. Spreading a group over several, or
 * splitting it by gender, is the same move run once per destination, each with
 * its own mentees: the server moves one mentee per transaction and ties no
 * write to the source clan as a whole, so the runs do not tread on each other.
 * This file only decides the groups; it is pure so it can be tested.
 */

export type MoveGender = 'female' | 'male' | null;

export interface SpreadMentee {
  id: string;
  gender: MoveGender;
}

export interface SpreadTarget {
  id: string;
  /** Mentees already seated there. */
  seated: number;
  /** Places left; null when the clan has no cap. */
  room?: number | null;
  /** Who the clan is for: a girls' or boys' clan takes only them; null is mixed. */
  audience?: MoveGender;
}

export interface Allocation<M extends SpreadMentee = SpreadMentee> {
  /** Target clan id → the mentees going there, in input order. */
  groups: Map<string, M[]>;
  /** Mentees with nowhere to go: every chosen clan is full, or no clan was chosen for them. */
  unplaced: M[];
}

const empty = <M extends SpreadMentee>(ids: string[]) => new Map<string, M[]>(ids.map((id) => [id, []]));

/**
 * Even out the clans: each mentee joins whichever chosen clan will then be the
 * smallest, counting who is already there. Girls are placed first, then boys,
 * then those not stated, so each clan gets a share of each rather than all of
 * one. A girls' or boys' clan only takes girls or boys; someone whose gender
 * is not recorded only goes to a mixed clan. A clan with no room left is
 * skipped; anyone nothing fits is returned as unplaced, never squeezed in.
 */
export function spreadEvenly<M extends SpreadMentee>(mentees: M[], targets: SpreadTarget[]): Allocation<M> {
  const groups = empty<M>(targets.map((t) => t.id));
  const unplaced: M[] = [];
  if (!targets.length) return { groups, unplaced: [...mentees] };

  const size = new Map(targets.map((t) => [t.id, t.seated]));
  const left = new Map(targets.map((t) => [t.id, t.room == null ? Infinity : Math.max(0, t.room)]));
  const rank = (g: MoveGender) => (g === 'female' ? 0 : g === 'male' ? 1 : 2);
  const order = [...mentees].sort((a, b) => rank(a.gender) - rank(b.gender));

  for (const m of order) {
    let best: SpreadTarget | null = null;
    for (const t of targets) {
      if ((left.get(t.id) ?? 0) <= 0) continue;
      if (t.audience && t.audience !== m.gender) continue;
      if (!best || size.get(t.id)! < size.get(best.id)!) best = t;
    }
    if (!best) { unplaced.push(m); continue; }
    groups.get(best.id)!.push(m);
    size.set(best.id, size.get(best.id)! + 1);
    left.set(best.id, left.get(best.id)! - 1);
  }
  // Back to the order the screen lists them in.
  const index = new Map(mentees.map((m, i) => [m.id, i]));
  for (const list of groups.values()) list.sort((a, b) => index.get(a.id)! - index.get(b.id)!);
  return { groups, unplaced };
}

/**
 * Girls to one clan, boys to another. Mentees whose gender is not recorded go
 * wherever `unstated` says. The same clan may be picked for both (then it is
 * one group). A side with no clan picked leaves its mentees unplaced.
 */
export function splitByGender<M extends SpreadMentee>(
  mentees: M[],
  { girls, boys, unstated }: { girls: string | null; boys: string | null; unstated: 'girls' | 'boys' },
): Allocation<M> {
  const ids = Array.from(new Set([girls, boys].filter((x): x is string => !!x)));
  const groups = empty<M>(ids);
  const unplaced: M[] = [];
  for (const m of mentees) {
    const side = m.gender === 'female' ? 'girls' : m.gender === 'male' ? 'boys' : unstated;
    const to = side === 'girls' ? girls : boys;
    if (to) groups.get(to)!.push(m); else unplaced.push(m);
  }
  return { groups, unplaced };
}

/** Clans a group would overfill: target id → how many over its room. */
export function overfilled(groups: Map<string, SpreadMentee[]>, targets: SpreadTarget[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of targets) {
    const n = groups.get(t.id)?.length ?? 0;
    if (t.room != null && n > t.room) out.set(t.id, n - t.room);
  }
  return out;
}
