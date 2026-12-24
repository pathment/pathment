'use client';

import { useMemo } from 'react';
import { SelectMenu, type SelectOption } from '@/components/shared/SelectMenu';
import type { RoundDestinations } from '@/lib/services/round-api';

const clansText = (n: number) => (n ? `${n} clan${n === 1 ? '' : 's'}` : 'No clans');

/**
 * Whose clans to look at: the round's own programme first, then every other
 * programme the person may place into, each with how many clans it has.
 */
export function ProgramPicker({ destinations, value, onChange, leading = [], disabled = false }: {
  destinations: RoundDestinations | undefined;
  value: string;
  onChange: (programId: string) => void;
  /** Options that go before the programmes. */
  leading?: SelectOption[];
  disabled?: boolean;
}) {
  const options = useMemo<SelectOption[]>(() => {
    const programs = destinations?.programs || [];
    const own = destinations?.ownProgramId;
    return [
      ...leading,
      ...programs.filter((p) => p.id === own).map((p) => ({
        value: p.id, label: p.name, meta: clansText(p.clanCount), group: "This round's programme",
      })),
      ...programs.filter((p) => p.id !== own).map((p) => ({
        value: p.id, label: p.name, meta: clansText(p.clanCount), group: 'Other programmes', disabled: !p.clanCount,
      })),
    ];
  }, [destinations, leading]);

  return (
    <SelectMenu
      value={value}
      onChange={onChange}
      options={options}
      placeholder="Loading programmes…"
      ariaLabel="Programme"
      disabled={disabled || !destinations}
    />
  );
}

export default ProgramPicker;
