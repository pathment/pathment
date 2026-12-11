'use client';

import { useMemo } from 'react';
import { Search, X } from 'lucide-react';
import { SelectMenu } from '@/components/shared/SelectMenu';
import type { ClanCardData } from '@/lib/clans/suggest';
import {
  NO_FILTERS, activeFilterCount, facetCounts, levelsIn, type ClanFilters, type FacetKey,
} from '@/lib/clans/filter';

/**
 * Search and filters over a list of clans — the same bar on every clan picker.
 *
 * A search box, then one compact menu per thing that tells clans apart
 * (taking people, cohort or standing, who it is for, level, status), each
 * option with how many clans it would show given the other filters. A facet
 * with only one value among these clans is not shown: it would filter nothing.
 */
const LABELS: Record<FacetKey, { name: string; options: [string, string][] }> = {
  availability: { name: 'Availability', options: [['all', 'Any availability'], ['taking', 'Taking people'], ['not', 'Not taking people']] },
  kind: { name: 'Type', options: [['all', 'All types'], ['cohort', 'Cohort'], ['standing', 'Standing']] },
  audience: { name: 'For', options: [['all', 'Girls, boys or mixed'], ['female', 'Girls'], ['male', 'Boys'], ['mixed', 'Mixed']] },
  state: { name: 'Status', options: [['all', 'Any status'], ['active', 'Active'], ['inactive', 'Paused or ended'], ['finished', 'Finished programme']] },
  level: { name: 'Level', options: [] },
};

export function ClanFilterBar({
  clans,
  value,
  onChange,
  facets = ['availability', 'kind', 'audience', 'level', 'state'],
  taking,
  placeholder = 'Search a clan, its mentor or level',
  trailing,
}: {
  clans: readonly (ClanCardData & { frozen?: boolean })[];
  value: ClanFilters;
  onChange: (next: ClanFilters) => void;
  facets?: FacetKey[];
  taking?: (c: ClanCardData) => boolean;
  placeholder?: string;
  /** Shown at the end of the row, e.g. "Select all shown". */
  trailing?: React.ReactNode;
}) {
  const levels = useMemo(() => levelsIn(clans), [clans]);
  const menus = facets.map((facet) => {
    const counts = facetCounts(clans, value, facet, { taking });
    const options = facet === 'level'
      ? [['', 'Any level'] as [string, string], ...levels.map((l) => [l, l.charAt(0).toUpperCase() + l.slice(1)] as [string, string])]
      : LABELS[facet].options;
    // Only worth showing when the clans differ on it (or it is already set).
    const distinct = options.filter(([k]) => k && k !== 'all' && (counts[k] ?? 0) > 0).length;
    const set = facet === 'level' ? !!value.level : value[facet] !== 'all';
    if (distinct < 2 && !set) return null;
    return { facet, counts, options };
  }).filter(Boolean) as { facet: FacetKey; counts: Record<string, number>; options: [string, string][] }[];

  const active = activeFilterCount(value);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="relative min-w-[12rem] flex-[1_1_14rem]">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          type="search"
          value={value.q}
          onChange={(e) => onChange({ ...value, q: e.target.value })}
          placeholder={placeholder}
          aria-label="Search clans"
          className="w-full rounded-xl border border-border bg-background py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
        />
      </label>
      {menus.map(({ facet, counts, options }) => (
        <SelectMenu
          key={facet}
          value={facet === 'level' ? value.level : value[facet]}
          onChange={(v) => onChange({ ...value, [facet]: v })}
          ariaLabel={LABELS[facet].name}
          className="min-w-[9.5rem]"
          options={options.map(([k, label]) => ({
            value: k,
            label,
            meta: String(k === '' ? counts.all ?? 0 : counts[k] ?? 0),
            disabled: k !== '' && k !== 'all' && !(counts[k] ?? 0) && (facet === 'level' ? value.level !== k : value[facet] !== k),
          }))}
        />
      ))}
      {active > 0 && (
        <button
          type="button"
          onClick={() => onChange(NO_FILTERS)}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden />Clear {active > 1 ? `${active} filters` : 'filter'}
        </button>
      )}
      {trailing && <div className="ml-auto">{trailing}</div>}
    </div>
  );
}

export default ClanFilterBar;
