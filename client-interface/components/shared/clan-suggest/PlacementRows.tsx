'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { Person, type PersonLike } from '@/components/shared/Person';
import { SelectMenu, type SelectOption } from '@/components/shared/SelectMenu';
import { ClanFitChips } from '@/components/shared/clan-suggest/ClanCard';
import {
  audienceLabel, sortForPicking, type ClanCardData, type ClanFit,
} from '@/lib/clans/suggest';

/** Short enough for a menu row: "5 seats left", "full", "no limit". */
const seatsLeft = (c: ClanCardData, extra: number) => {
  if (!c.cap) return 'no limit';
  const left = c.cap - c.seated - extra;
  return left > 0 ? `${left} seat${left === 1 ? '' : 's'} left` : 'full';
};

/**
 * People and the clan each is going to — the same list on every screen that
 * places more than one person at once (intake assignment, the handover pool,
 * a selection round).
 *
 * Each row arrives with the system's suggestion already chosen and says why
 * ("Serves Level 2 · Girls' clan · fewest active mentees"), with chips for how
 * the clan fits that person. Any row can be pointed at another clan or skipped,
 * and put back on its suggestion in one click. A row someone already settled
 * is shown, locked.
 *
 * A long list is worked as groups, not scrolled: search for a person, show
 * only the rows that still need a clan or that you changed, or everyone going
 * to one clan — and send everybody showing to another clan at once.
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
  /** Already settled: the text to show instead of a picker. */
  locked?: string | null;
  /** Only these clans may be chosen for this row (default: all). */
  clanIds?: readonly string[];
}

const PAGE = 8;
type Filter = { kind: 'all' } | { kind: 'needs' } | { kind: 'changed' } | { kind: 'clan'; clanId: string };

export function PlacementRows({
  rows,
  clans,
  onChange,
  onSkip,
  busy = false,
  allowProblemPick = false,
  emptyText = 'Nobody to place.',
  limit = PAGE,
  showProgram = false,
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
  /** Name each clan's programme, when they come from more than one. */
  showProgram?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const byId = useMemo(() => new Map(clans.map((c) => [c.id, c])), [clans]);
  const ordered = useMemo(() => sortForPicking(clans), [clans]);

  // Seats already spoken for in this run, per clan, so every menu is honest.
  const planned = useMemo(() => {
    const out: Record<string, number> = {};
    for (const r of rows) if (!r.locked && r.clanId) out[r.clanId] = (out[r.clanId] || 0) + 1;
    return out;
  }, [rows]);

  const isManual = (r: PlacementRow) => !r.locked && r.clanId !== (r.suggestedClanId ?? r.clanId);
  const counts = useMemo(() => ({
    needs: rows.filter((r) => !r.locked && !r.clanId).length,
    changed: rows.filter(isManual).length,
  }), [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // Where people are going, busiest first: the quickest way to check a run.
  const destinations = useMemo(() => Object.entries(planned)
    .map(([clanId, n]) => ({ clanId, n, name: byId.get(clanId)?.name || 'A clan' }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)), [planned, byId]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (needle) {
        const who = `${r.person.name || ''} ${r.person.firstName || ''} ${r.person.lastName || ''} ${r.person.email || ''}`.toLowerCase();
        if (!who.includes(needle)) return false;
      }
      if (filter.kind === 'needs') return !r.locked && !r.clanId;
      if (filter.kind === 'changed') return isManual(r);
      if (filter.kind === 'clan') return !r.locked && r.clanId === filter.clanId;
      return true;
    });
  }, [rows, query, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The menu for one row (or for a group, when `row` is null). */
  const optionsFor = (row: PlacementRow | null, extraFor: (c: ClanCardData) => number): SelectOption[] => {
    const allowed = row?.clanIds ? new Set(row.clanIds) : null;
    const list = ordered.filter((c) => !allowed || allowed.has(c.id));
    const option = (c: ClanCardData, group: string): SelectOption => {
      const extra = extraFor(c);
      const full = !!c.cap && c.seated + extra >= c.cap;
      const blocked = (!!c.problem && !allowProblemPick) || (full && c.id !== row?.clanId);
      return {
        value: c.id,
        label: c.name,
        group,
        description: [audienceLabel(c.audience), seatsLeft(c, extra), c.lead?.name ? `led by ${c.lead.name}` : 'no lead mentor',
          showProgram ? c.programName : null].filter(Boolean)
          .join(' · '),
        meta: c.problem || (c.inactive ? 'Inactive' : undefined),
        disabled: blocked,
      };
    };
    const suggested = row?.suggestedClanId ? list.find((c) => c.id === row.suggestedClanId) : null;
    const rest = list.filter((c) => c.id !== suggested?.id);
    const taking = rest.filter((c) => !c.inactive && !c.problem && !(c.cap && c.seated + extraFor(c) >= c.cap));
    const others = rest.filter((c) => !taking.includes(c));
    return [
      ...(suggested ? [option(suggested, 'Suggested')] : []),
      ...taking.map((c) => option(c, 'Taking people')),
      ...others.map((c) => option(c, 'Full or not suggested')),
      { value: '', label: 'No clan for now', group: ' ', description: 'Leave them out of this run' },
    ];
  };

  if (!rows.length) return <p className="py-10 text-center text-sm text-muted-foreground">{emptyText}</p>;

  const narrowed = filter.kind !== 'all' || !!query.trim();
  const visible = narrowed || !limit || expanded ? shown : shown.slice(0, limit);
  const movable = shown.filter((r) => !r.locked);
  const showTools = rows.length > 5;

  const chip = (active: boolean, onClick: () => void, children: ReactNode, tone = '', key?: string) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
        active ? 'border-brand-600 bg-brand-600 text-white' : `border-border bg-card text-muted-foreground hover:text-foreground ${tone}`
      }`}
    >
      {children}
    </button>
  );

  return (
    <div className="space-y-2">
      {showTools && (
        <div className="space-y-2 rounded-2xl border border-border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[12rem] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a person"
                className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
              />
            </label>
            {chip(filter.kind === 'all', () => setFilter({ kind: 'all' }), <>All {rows.length}</>)}
            {counts.needs > 0 && chip(filter.kind === 'needs', () => setFilter({ kind: 'needs' }), <>Needs a clan {counts.needs}</>, 'text-amber-700 dark:text-amber-300')}
            {counts.changed > 0 && chip(filter.kind === 'changed', () => setFilter({ kind: 'changed' }), <>Changed by you {counts.changed}</>)}
          </div>
          {destinations.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Going to</span>
              {destinations.map((d) => chip(
                filter.kind === 'clan' && filter.clanId === d.clanId,
                () => setFilter(filter.kind === 'clan' && filter.clanId === d.clanId ? { kind: 'all' } : { kind: 'clan', clanId: d.clanId }),
                <><span className="max-w-[10rem] truncate">{d.name}</span><span className="tabular-nums opacity-80">{d.n}</span></>,
                '', d.clanId,
              ))}
            </div>
          )}
          {narrowed && movable.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
              <span>Send all {movable.length} showing to</span>
              <SelectMenu
                value=""
                onChange={(clanId) => { for (const r of movable) onChange(r.key, clanId || null); }}
                options={optionsFor(null, (c) => (planned[c.id] || 0) - movable.filter((r) => r.clanId === c.id).length + movable.length - 1)}
                placeholder="Pick a clan…"
                ariaLabel="Send everyone showing to a clan"
                disabled={busy}
                className="min-w-[14rem]"
              />
            </div>
          )}
        </div>
      )}

      {!shown.length ? (
        <p className="rounded-2xl border border-border bg-card py-8 text-center text-sm text-muted-foreground">Nobody matches.</p>
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card [&>li:first-child]:rounded-t-2xl [&>li:last-child]:rounded-b-2xl">
          {visible.map((r) => {
            const clan = r.clanId ? byId.get(r.clanId) : null;
            const manual = isManual(r);
            return (
              <li key={r.key} className={`flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 ${!r.locked && !r.clanId ? 'bg-amber-50/50 dark:bg-amber-950/10' : ''}`}>
                <div className="min-w-48 flex-1">
                  <Person person={r.person} size="sm" secondary={r.detail ?? null} />
                  {r.note && <p className="mt-1 pl-10 text-[11px] text-brand-700 dark:text-brand-300">{r.note}</p>}
                </div>
                <ArrowRight className="mt-2.5 hidden h-3.5 w-3.5 shrink-0 text-muted-foreground sm:block" aria-hidden />
                <div className="w-full space-y-1.5 sm:w-80">
                  {r.locked ? (
                    <p className="pt-1.5 text-xs text-muted-foreground">{r.locked}</p>
                  ) : (
                    <>
                      <SelectMenu
                        value={r.clanId ?? ''}
                        onChange={(v) => onChange(r.key, v || null)}
                        options={optionsFor(r, (c) => (planned[c.id] || 0) - (c.id === r.clanId ? 1 : 0))}
                        placeholder="Choose a clan"
                        ariaLabel={`Clan for ${r.person.name || r.person.email || 'this person'}`}
                        disabled={busy}
                      />
                      {manual ? (
                        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                          Chosen by you
                          {r.suggestedClanId && (
                            <button
                              type="button"
                              onClick={() => onChange(r.key, r.suggestedClanId ?? null)}
                              disabled={busy}
                              className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline dark:text-brand-300"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden />Back to {byId.get(r.suggestedClanId)?.name || 'the suggestion'}
                            </button>
                          )}
                        </p>
                      ) : r.clanId ? (
                        <p className="flex items-start gap-1 text-xs text-muted-foreground">
                          <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-brand-600" aria-hidden />
                          <span>{r.reason || 'Suggested'}</span>
                        </p>
                      ) : (
                        <p className="text-xs font-medium text-amber-700 dark:text-amber-300">{r.reason || 'No clan suggested. Pick one'}</p>
                      )}
                      {!manual && clan && <ClanFitChips fit={r.fit} clan={clan} />}
                      {clan?.inactive && <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">Inactive clan, placed only because you chose it</p>}
                    </>
                  )}
                </div>
                {onSkip && !r.locked && (
                  <button
                    type="button"
                    onClick={() => onSkip(r.key)}
                    disabled={busy}
                    aria-label={`Skip ${r.person.name || 'this person'}`}
                    title="Leave them out for now"
                    className="mt-1 rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!narrowed && limit > 0 && shown.length > limit && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-800 dark:text-brand-300"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden />
          {expanded ? 'Show fewer' : `Show all ${shown.length}`}
        </button>
      )}
    </div>
  );
}

export default PlacementRows;
