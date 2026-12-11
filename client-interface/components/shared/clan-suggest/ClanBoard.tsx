'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronRight, Users2 } from 'lucide-react';
import { ClanCard } from '@/components/shared/clan-suggest/ClanCard';
import { ClanFilterBar } from '@/components/shared/clan-suggest/ClanFilterBar';
import { NO_FILTERS, filterClans, type ClanFilters } from '@/lib/clans/filter';
import {
  boardSummary, isTaking, sortForPicking, type ClanCardData, type ClanFit,
} from '@/lib/clans/suggest';

/**
 * A programme's clans at a glance — the same board on every "which clan?" screen.
 *
 * The summary answers what an admin distributing people actually asks first:
 * how many clans are taking people and how many are not (inactive, full, no
 * lead), how many seats are free once this run lands, how many mentees attend
 * and how many are paused, and how many clans are for girls, for boys, or
 * mixed. Below it, one ClanCard per clan.
 *
 * Read-only by default. Give it `onChange` and it becomes a radio group (pick
 * one clan); give it `onToggleExclude` and each clan can be left out of a run.
 */
export function ClanBoard<T extends ClanCardData>({
  clans,
  planned = {},
  fits = {},
  suggestedId = null,
  value,
  onChange,
  disabledReason,
  notes = {},
  excluded = [],
  onToggleExclude,
  title = 'Clans',
  description,
  showProgram = false,
  collapsible = false,
  defaultOpen = true,
  headerExtra,
  unplaced = 0,
}: {
  clans: readonly T[];
  /** People about to land in each clan in this run. */
  planned?: Record<string, number>;
  /** How each clan fits the person in view. */
  fits?: Record<string, ClanFit | null | undefined>;
  suggestedId?: string | null;
  value?: string | null;
  onChange?: (clan: T) => void;
  /** Why a clan cannot be chosen in this flow at all. */
  disabledReason?: (clan: T) => string | null;
  /** Why the system would not suggest a clan for the person in view. */
  notes?: Record<string, string | null | undefined>;
  excluded?: readonly string[];
  onToggleExclude?: (clanId: string) => void;
  title?: string;
  description?: ReactNode;
  showProgram?: boolean;
  collapsible?: boolean;
  defaultOpen?: boolean;
  headerExtra?: ReactNode;
  /** People in this run nothing could be suggested for. */
  unplaced?: number;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [filters, setFilters] = useState<ClanFilters>(NO_FILTERS);
  const excludedSet = useMemo(() => new Set(excluded), [excluded]);
  // A clan left out of this run is not taking anybody in it.
  const taking = useMemo(() => (c: ClanCardData) => isTaking(c) && !excludedSet.has(c.id), [excludedSet]);
  // A clan left out of this run takes nobody in it, so it does not count as taking people or as free seats.
  const summary = useMemo(() => {
    const all = boardSummary(clans, planned);
    if (!excludedSet.size) return all;
    const run = boardSummary(clans.filter((c) => !excludedSet.has(c.id)), planned);
    return { ...all, taking: run.taking, freeSeats: run.freeSeats };
  }, [clans, planned, excludedSet]);

  const shown = useMemo(() => {
    const ordered = onChange ? sortForPicking(clans, suggestedId) : [...clans];
    const out = filterClans(ordered, filters, { taking });
    // The chosen clan stays in view whatever the filters say.
    const chosen = onChange && value ? ordered.find((c) => c.id === value) : null;
    return chosen && !out.includes(chosen) ? [chosen, ...out] : out;
  }, [clans, onChange, suggestedId, filters, taking, value]);

  const stat = (n: number | string, label: string, tone = 'text-foreground') => (
    <span className="whitespace-nowrap"><span className={`font-semibold tabular-nums ${tone}`}>{n}</span> {label}</span>
  );

  const header = (
    <div className="min-w-0 flex-1">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Users2 className="h-4 w-4 text-brand-600" aria-hidden />{title}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {stat(clans.length, clans.length === 1 ? 'clan' : 'clans')}
        {excludedSet.size > 0 && stat(excludedSet.size, 'left out')}
        {stat(summary.taking, 'taking people', 'text-emerald-700 dark:text-emerald-400')}
        {summary.inactive > 0 && stat(summary.inactive, 'inactive', 'text-amber-700 dark:text-amber-300')}
        {summary.full > 0 && stat(summary.full, 'full', 'text-amber-700 dark:text-amber-300')}
        {summary.withProblem > 0 && stat(summary.withProblem, 'need attention', 'text-rose-700 dark:text-rose-400')}
        {stat(summary.freeSeats === null ? 'Unlimited' : summary.freeSeats, 'seats free')}
        {stat(summary.attending, 'attending')}
        {summary.paused > 0 && stat(summary.paused, 'paused')}
        <span className="whitespace-nowrap">Girls {summary.girls} · Boys {summary.boys} · Mixed {summary.mixed}</span>
      </p>
      {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
    </div>
  );

  return (
    <section className="rounded-2xl border border-border bg-muted/20">
      <div className="flex items-start gap-3 p-4">
        {collapsible ? (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-2 text-left">
            <ChevronRight className={`mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
            {header}
          </button>
        ) : header}
        {headerExtra}
      </div>

      {open && (
        <div className="space-y-3 border-t border-border p-4">
          {unplaced > 0 && (
            <p className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              {`${unplaced} ${unplaced === 1 ? 'person has' : 'people have'} no clan that fits with room — raise a clan's limit, mark a clan active, or choose by hand.`}
            </p>
          )}
          {clans.length > 4 && (
            <ClanFilterBar
              clans={clans}
              value={filters}
              onChange={setFilters}
              taking={taking}
              facets={showProgram ? ['availability', 'kind', 'audience', 'level', 'state'] : ['availability', 'kind', 'audience', 'level']}
              trailing={<span className="text-xs tabular-nums text-muted-foreground">{shown.length} of {clans.length}</span>}
            />
          )}
          {!clans.length ? (
            <p className="text-sm text-muted-foreground">This programme has no clans yet. Create one first.</p>
          ) : !shown.length ? (
            <p className="text-sm text-muted-foreground">
              No clan matches.{' '}
              <button type="button" onClick={() => setFilters(NO_FILTERS)} className="font-medium text-brand-700 hover:underline dark:text-brand-300">Clear the filters</button>
            </p>
          ) : (
            <div className="@container">
            <div
              role={onChange ? 'radiogroup' : undefined}
              aria-label={onChange ? title : undefined}
              className={`grid gap-2 ${onChange ? '@2xl:grid-cols-2' : 'sm:grid-cols-2'}`}
            >
              {shown.map((c) => {
                const out = excludedSet.has(c.id);
                return (
                  <ClanCard
                    key={c.id}
                    clan={c}
                    planned={planned[c.id] || 0}
                    fit={fits[c.id]}
                    suggested={c.id === suggestedId}
                    selected={!!onChange && value === c.id}
                    onSelect={onChange ? () => onChange(c) : undefined}
                    disabledReason={disabledReason?.(c) || null}
                    note={out ? 'Left out of this run' : notes[c.id] || null}
                    showProgram={showProgram}
                    footer={onToggleExclude && !c.inactive ? (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onToggleExclude(c.id); }}
                        className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300"
                      >
                        {out ? 'Include in this run' : 'Leave out of this run'}
                      </button>
                    ) : undefined}
                  />
                );
              })}
            </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default ClanBoard;
