'use client';

import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useApiQuery } from '@/lib/query';
import { qk } from '@/lib/query/keys';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { ProgramPicker } from '@/components/admin/rounds/ProgramPicker';
import { ErrorNote, Spinner, label as labelCls } from '@/components/admin/pools/poolUi';
import { roundApi } from '@/lib/services/round-api';
import { ACTIVE_ONLY } from '@/lib/clans/filter';
import type { ClanCardData } from '@/lib/clans/suggest';

/**
 * The clans a round places into.
 *
 * It opens on the round's own programme and its active clans. Another
 * programme is one menu away, and what is ticked stays ticked across
 * programmes, so a round can feed clans in several at once. The ticked clans
 * are listed on top because most of them are out of sight at any moment.
 */
export function RoundClanTargets({ roundId, programId, value, onChange, disabled = false }: {
  roundId: string;
  /** The round's own programme. */
  programId: string;
  value: string[];
  onChange: (clanIds: string[]) => void;
  disabled?: boolean;
}) {
  const [viewing, setViewing] = useState(programId);
  const query = useApiQuery({
    queryKey: qk.round.destinations(roundId, viewing),
    queryFn: () => roundApi.destinations(roundId, viewing),
    errorMessage: 'Could not load the clans',
  });
  // The round's own answer keeps the menu filled while another programme loads.
  const own = useApiQuery({
    queryKey: qk.round.destinations(roundId, programId),
    queryFn: () => roundApi.destinations(roundId, programId),
  });
  const destinations = query.data || own.data;

  // Clans ticked in a programme that is no longer on screen, so they keep their name.
  const [ticked, setTicked] = useState<Record<string, ClanCardData>>({});
  const known = useMemo(() => new Map<string, ClanCardData>([
    ...Object.entries(ticked),
    ...[...(own.data?.chosen || []), ...(own.data?.clans || []), ...(query.data?.clans || [])].map((c) => [c.id, c] as const),
  ]), [ticked, own.data, query.data]);

  const toggle = (clan: ClanCardData) => {
    setTicked((prev) => ({ ...prev, [clan.id]: clan }));
    onChange(value.includes(clan.id) ? value.filter((id) => id !== clan.id) : [...value, clan.id]);
  };
  const programName = destinations?.programs.find((p) => p.id === viewing)?.name;

  return (
    <div className="space-y-3">
      <div>
        <p className={labelCls}>Clans to place into</p>
        <p className="text-xs text-muted-foreground">
          {value.length
            ? 'Selected candidates are suggested these clans. You can still send anybody elsewhere when you move them.'
            : "None chosen, so candidates are suggested any active clan of this round's programme."}
        </p>
      </div>

      {value.length > 0 && destinations && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen clans">
          {value.map((id) => {
            const clan = known.get(id);
            return (
              <li key={id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 py-1 pl-3 pr-1.5 text-xs text-brand-800 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-200">
                <span className="truncate font-medium">{clan?.name || 'A clan that no longer exists'}</span>
                {clan && clan.programId !== programId && clan.programName && <span className="truncate opacity-75">{clan.programName}</span>}
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => onChange(value.filter((x) => x !== id))}
                    aria-label={`Remove ${clan?.name || 'this clan'}`}
                    className="rounded-full p-0.5 hover:bg-brand-100 dark:hover:bg-brand-500/20"
                  >
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ProgramPicker destinations={destinations} value={viewing} onChange={setViewing} />

      {query.error ? <ErrorNote>{query.error}</ErrorNote> : !query.data ? <Spinner /> : (
        <ClanBoard
          key={viewing}
          clans={query.data.clans}
          title={programName ? `${programName} clans` : 'Clans'}
          selectedIds={value}
          onToggle={disabled ? undefined : toggle}
          initialFilters={ACTIVE_ONLY}
          facets={['kind', 'state', 'availability', 'audience', 'level']}
          scroll
          emptyText="This programme has no clans to place into yet. Choose another programme above."
        />
      )}
    </div>
  );
}

export default RoundClanTargets;
