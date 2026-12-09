'use client';

import { useMemo, useState } from 'react';
import { Sparkles, Loader2, AlertTriangle } from 'lucide-react';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { PlacementRows, type PlacementRow } from '@/components/shared/clan-suggest/PlacementRows';
import { plannedBy } from '@/lib/clans/suggest';
import type { ClaimableClan, PoolSuggestions } from '@/lib/services/handover-pool-api';

/**
 * The system's plan for the whole pool, accepted in one click.
 *
 * Every open offer arrives with a proposed clan already chosen by the shared
 * rules every placement screen uses: a clan for their gender before a mixed
 * one (never the other gender's), then the active clan in their programme with
 * the fewest attending mentees, spread across the batch. If the plan looks
 * right the admin presses one button. Any row can be pointed elsewhere or
 * skipped first, and the clans' board shows where everyone is landing.
 */
export function PoolSuggestionsPanel({
  data,
  clans,
  busy,
  onApply,
}: {
  data: PoolSuggestions | undefined;
  clans: ClaimableClan[];
  busy: boolean;
  onApply: (placements: { entryId: string; toClanId: string }[]) => void;
}) {
  // Only the admin's overrides are stored; every other row uses the suggestion,
  // so a refreshed suggestion set needs no syncing. Placed entries drop out of
  // `data`, taking their overrides with them.
  const [plan, setPlan] = useState<Record<string, string | null>>({});
  const [skipped, setSkipped] = useState<Set<string>>(new Set());

  const live = useMemo(() => (data?.suggestions ?? []).filter((s) => !skipped.has(s.entryId)), [data, skipped]);
  const clanById = useMemo(() => new Map(clans.map((c) => [c.id, c])), [clans]);

  const rows: PlacementRow[] = live.map((s) => {
    const programId = clanById.get(s.toClanId)?.programId;
    const chosen = s.entryId in plan ? plan[s.entryId] : s.toClanId;
    return {
      key: s.entryId,
      person: { id: s.menteeId, name: s.menteeName },
      detail: `From ${s.fromClan?.name || 'no clan'}`,
      clanId: chosen,
      suggestedClanId: s.toClanId,
      reason: s.reason,
      fit: s.fit,
      // Their own programme's clans, never the one they are leaving.
      clanIds: clans.filter((c) => c.programId === programId && c.id !== s.fromClan?.id && c.available).map((c) => c.id),
    };
  });
  const placements = rows.filter((r) => r.clanId).map((r) => ({ entryId: r.key, toClanId: r.clanId as string }));
  const clanCount = new Set(placements.map((p) => p.toClanId)).size;
  const unplaced = data?.unplaced ?? [];
  // The board covers the programmes these people are moving within.
  const programs = new Set(live.map((s) => clanById.get(s.toClanId)?.programId).filter(Boolean));
  const boardClans = clans.filter((c) => programs.has(c.programId));

  if (!data || (!data.suggestions.length && !unplaced.length)) return null;

  return (
    <section className="space-y-4 rounded-3xl border border-brand-200 bg-brand-50/40 p-5 dark:border-brand-500/30 dark:bg-brand-950/20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Sparkles className="h-4 w-4 text-brand-600" aria-hidden />
            Suggested placements
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {rows.length
              ? <>{placements.length} mentee{placements.length === 1 ? '' : 's'} spread across {clanCount} clan{clanCount === 1 ? '' : 's'}: girls to girls&apos; clans, boys to boys&apos;, then the lightest clan. Inactive clans are skipped.</>
              : 'Nothing left to place from the suggestions.'}
          </p>
        </div>
        {!!placements.length && (
          <button
            type="button"
            onClick={() => onApply(placements)}
            disabled={busy}
            className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
            Place all {placements.length}
          </button>
        )}
      </div>

      {!!rows.length && (
        <PlacementRows
          rows={rows}
          clans={clans}
          busy={busy}
          onChange={(key, clanId) => setPlan((p) => ({ ...p, [key]: clanId }))}
          onSkip={(key) => setSkipped((prev) => new Set(prev).add(key))}
          limit={5}
        />
      )}

      {!!unplaced.length && (
        <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/25 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            {unplaced.length} could not be suggested: {[...new Set(unplaced.map((u) => u.reason))].join(' · ')}.
            {' '}Place them by hand below, or mark a clan active.
          </span>
        </div>
      )}

      {!!boardClans.length && (
        <ClanBoard
          clans={boardClans}
          planned={plannedBy(rows)}
          title="Where they are going"
          collapsible
          defaultOpen={false}
        />
      )}
    </section>
  );
}

export default PoolSuggestionsPanel;
