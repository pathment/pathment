'use client';

import { useId, useMemo, useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';
import { ClanCard } from '@/components/shared/clan-suggest/ClanCard';
import type { ClanCardData, ClanFit } from '@/lib/clans/suggest';

/**
 * Choose the clan someone moves into — any programme, standing clans included.
 *
 * The question an admin (or the mentee) actually has is not "which clans
 * exist" but "which of these is alive": are its mentors running the weekly
 * review? So every row says it, in words, next to the clan's own on/off
 * status. Suggestions lead; then the mentee's own programme; then the rest,
 * each programme under its name.
 */

export interface DestinationOption {
  id: string;
  name: string;
  kind?: 'cohort' | 'standing';
  status?: string;
  programId: string | null;
  programName: string | null;
  mentor: string | null;
  mentees: number;
  reviewWeeks?: number;
  lastReviewAt?: string | null;
  activity?: 'regular' | 'irregular' | 'none';
  sameProgram?: boolean;
  preferred?: boolean;
  /** "Continues <closed clan>": the standing clan a closed one became. */
  continues?: string | null;
  suggested?: boolean;
  // The shared clan card (lib/clans/suggest), when the server sends it.
  active?: number;
  paused?: number;
  seated?: number;
  cap?: number | null;
  room?: number | null;
  full?: boolean;
  audience?: ClanCardData['audience'];
  audienceSource?: ClanCardData['audienceSource'];
  levels?: string[];
  lead?: ClanCardData['lead'];
  problem?: string | null;
  /** How it fits the person moving. */
  fit?: ClanFit | null;
  /** Why the system will not suggest it — still choosable. */
  blocked?: string | null;
}

/** An option as the shared clan card, filling what an older response leaves out. */
function asCard(c: DestinationOption): ClanCardData {
  return {
    ...c,
    status: c.status ?? null,
    kind: c.kind ?? null,
    active: c.active ?? c.mentees,
    paused: c.paused ?? 0,
    seated: c.seated ?? c.mentees,
    cap: c.cap ?? null,
    lead: c.lead ?? (c.mentor ? { id: '', name: c.mentor } : null),
  };
}

export function ClanDestinationPicker({
  clans,
  value,
  onChange,
  preferredLabel = 'Their preference',
}: {
  clans: DestinationOption[];
  value: string;
  onChange: (clan: DestinationOption) => void;
  preferredLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = q
      ? clans.filter((c) => `${c.name} ${c.programName || ''} ${c.mentor || ''}`.toLowerCase().includes(q))
      : clans;
    const top = q ? [] : shown.filter((c) => c.preferred || c.suggested);
    const topIds = new Set(top.map((c) => c.id));
    const rest = shown.filter((c) => !topIds.has(c.id));
    // Own programme first, then the others by name, each in the order given (already ranked).
    const byProgram = new Map<string, { name: string; own: boolean; clans: DestinationOption[] }>();
    for (const c of rest) {
      const key = c.programId || 'none';
      if (!byProgram.has(key)) byProgram.set(key, { name: c.programName || 'Other', own: !!c.sameProgram, clans: [] });
      byProgram.get(key)!.clans.push(c);
    }
    const programs = [...byProgram.values()].sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
    return { top, programs, empty: shown.length === 0 };
  }, [clans, query]);

  return (
    <div className="space-y-3">
      <div className="relative">
        <label htmlFor={searchId} className="sr-only">Search clans</label>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
        <input
          id={searchId}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${clans.length} clans, programs or mentors…`}
          className="w-full rounded-xl border border-slate-200 bg-card py-2.5 pl-9 pr-9 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
        {query && (
          <button type="button" onClick={() => setQuery('')} aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div role="radiogroup" aria-label="Destination clan" className="max-h-[22rem] space-y-4 overflow-y-auto pr-1">
        {groups.empty && <p className="py-6 text-center text-sm text-slate-500">No clan matches “{query}”.</p>}
        {groups.top.length > 0 && (
          <Group title="Suggested" icon={<Sparkles className="h-3.5 w-3.5 text-brand-600" />}>
            {groups.top.map((c) => <Row key={c.id} clan={c} selected={value === c.id} onPick={onChange} preferredLabel={preferredLabel} />)}
          </Group>
        )}
        {groups.programs.map((g) => (
          <Group key={g.name} title={g.own ? `${g.name} · their program` : g.name}>
            {g.clans.map((c) => <Row key={c.id} clan={c} selected={value === c.id} onPick={onChange} preferredLabel={preferredLabel} />)}
          </Group>
        ))}
      </div>
    </div>
  );
}

function Group({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{icon}{title}</p>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function Row({ clan: c, selected, onPick, preferredLabel }: {
  clan: DestinationOption; selected: boolean; onPick: (c: DestinationOption) => void; preferredLabel: string;
}) {
  return (
    <ClanCard
      clan={asCard(c)}
      fit={c.fit}
      selected={selected}
      onSelect={() => onPick(c)}
      preferred={!!c.preferred}
      preferredLabel={preferredLabel}
      showProgram={false}
      note={c.blocked && !c.preferred ? `Not suggested: ${c.blocked}` : null}
      badges={c.continues ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          Continues {c.continues}
        </span>
      ) : null}
    />
  );
}
