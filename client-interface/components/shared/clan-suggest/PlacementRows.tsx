'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, X } from 'lucide-react';
import { Person, type PersonLike } from '@/components/shared/Person';
import { ClanFitChips } from '@/components/shared/clan-suggest/ClanCard';
import {
  audienceLabel, sortForPicking, type ClanCardData, type ClanFit,
} from '@/lib/clans/suggest';

/** Short enough for a dropdown: "5 left", "full", "no limit". */
const seatsLeft = (c: ClanCardData, extra: number) => {
  if (!c.cap) return 'no limit';
  const left = c.cap - c.seated - extra;
  return left > 0 ? `${left} left` : 'full';
};

/**
 * People and the clan each is going to — the same list on every screen that
 * places more than one person at once (intake assignment, the handover pool,
 * a selection round).
 *
 * Each row arrives with the system's suggestion already chosen and says why
 * ("Serves Level 2 · Girls' clan · fewest active mentees"), with chips for how
 * the clan fits that person. Any row can be pointed at another clan — the
 * dropdown shows each clan's seats, including the people already headed there
 * in this run — or skipped. A row someone already settled is shown, locked.
 */
export interface PlacementRow {
  key: string;
  person: PersonLike;
  /** The line under their name: level, gender, where they come from. */
  detail?: ReactNode;
  /** Something to know about them (an expired invite, say). */
  note?: string | null;
  /** The clan they are going to now — suggested, or chosen. */
  clanId: string | null;
  /** The system's suggestion, so a manual change can be told apart. */
  suggestedClanId?: string | null;
  reason?: string | null;
  fit?: ClanFit | null;
  /** Already settled: the text to show instead of a dropdown. */
  locked?: string | null;
  /** Only these clans may be chosen for this row (default: all). */
  clanIds?: readonly string[];
}

const PAGE = 8;

export function PlacementRows({
  rows,
  clans,
  onChange,
  onSkip,
  busy = false,
  allowProblemPick = false,
  emptyText = 'Nobody to place.',
  limit = PAGE,
}: {
  rows: readonly PlacementRow[];
  clans: readonly ClanCardData[];
  onChange: (key: string, clanId: string | null) => void;
  onSkip?: (key: string) => void;
  busy?: boolean;
  /** Whether a clan with a problem (no lead mentor, say) may still be picked by hand. */
  allowProblemPick?: boolean;
  emptyText?: string;
  /** How many rows show before "Show all". 0 = all. */
  limit?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const byId = useMemo(() => new Map(clans.map((c) => [c.id, c])), [clans]);
  // Seats already spoken for in this run, per clan, so the dropdown is honest.
  const planned = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of rows) if (!r.locked && r.clanId) out[r.clanId] = (out[r.clanId] || 0) + 1;
    return out;
  }, [rows]);
  const ordered = useMemo(() => sortForPicking(clans), [clans]);

  if (!rows.length) return <p className="py-10 text-center text-sm text-muted-foreground">{emptyText}</p>;
  const visible = !limit || expanded ? rows : rows.slice(0, limit);

  return (
    <div>
      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
        {visible.map((r) => {
          const clan = r.clanId ? byId.get(r.clanId) : null;
          const manual = !r.locked && r.clanId !== (r.suggestedClanId ?? r.clanId);
          const allowed = r.clanIds ? new Set(r.clanIds) : null;
          return (
            <li key={r.key} className={`flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 ${!r.locked && !r.clanId ? 'bg-amber-50/50 dark:bg-amber-950/10' : ''}`}>
              <div className="min-w-48 flex-1">
                <Person person={r.person} size="sm" secondary={r.detail ?? null} />
                {r.note && <p className="mt-1 pl-10 text-[11px] text-brand-700 dark:text-brand-300">{r.note}</p>}
              </div>
              <ArrowRight className="mt-2 hidden h-3.5 w-3.5 shrink-0 text-muted-foreground sm:block" aria-hidden />
              <div className="w-full space-y-1 sm:w-72">
                {r.locked ? (
                  <p className="pt-1.5 text-xs text-muted-foreground">{r.locked}</p>
                ) : (
                  <select
                    value={r.clanId ?? ''}
                    onChange={(e) => onChange(r.key, e.target.value || null)}
                    disabled={busy}
                    aria-label={`Clan for ${r.person.name || r.person.email || 'this person'}`}
                    className={`w-full rounded-xl border bg-card px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500 ${r.clanId ? 'border-border' : 'border-amber-300'}`}
                  >
                    <option value="">— Choose a clan —</option>
                    {ordered.filter((c) => !allowed || allowed.has(c.id)).map((c) => {
                      const extra = (planned[c.id] || 0) - (c.id === r.clanId ? 1 : 0);
                      const full = !!c.cap && c.seated + extra >= c.cap;
                      const blocked = (!!c.problem && !allowProblemPick) || (full && c.id !== r.clanId);
                      return (
                        <option key={c.id} value={c.id} disabled={blocked}>
                          {`${c.name} · ${audienceLabel(c.audience)} · ${seatsLeft(c, extra)}${c.inactive ? ' · inactive' : ''}${c.problem ? ` · ${c.problem}` : ''}`}
                        </option>
                      );
                    })}
                  </select>
                )}
                {!r.locked && (
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">
                      {manual ? 'Chosen by you' : r.reason || (r.clanId ? '' : 'No clan suggested')}
                    </p>
                    {!manual && clan && <ClanFitChips fit={r.fit} clan={clan} />}
                    {clan?.inactive && <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">Inactive clan — placed only because you chose it</p>}
                  </div>
                )}
              </div>
              {onSkip && !r.locked && (
                <button
                  type="button"
                  onClick={() => onSkip(r.key)}
                  disabled={busy}
                  aria-label={`Skip ${r.person.name || 'this person'}`}
                  title="Leave them out for now"
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {limit > 0 && rows.length > limit && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-800 dark:text-brand-300"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden />
          {expanded ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

export default PlacementRows;
