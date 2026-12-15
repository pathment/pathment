'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/shared/ErrorState';
import { qk, STALE, useApiQuery, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import { amountText, formatMoney, parseAmount } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { fieldClass, primaryButton, RowsSkeleton } from './AbsenceParts';

/** The highest fine a mentor may set, one per currency. */
export function AdminAbsenceLimits({ canEdit }: { canEdit: boolean }) {
  const invalidate = useInvalidate();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const { data, loading, error, refetch } = useApiQuery({ queryKey: qk.absence.limits, queryFn: absenceCreditsApi.admin.limits, staleTime: STALE.medium, errorMessage: 'Could not load the limits' });
  if (loading) return <RowsSkeleton />;
  if (error || !data) return <ErrorState message={error || undefined} onRetry={refetch} />;

  const problemOf = (code: string) => {
    const row = data.find((r) => r.code === code)!;
    const minor = parseAmount(draft[code]);
    if (!minor) return 'Enter an amount above zero';
    return minor < row.highestFineMinor ? `A clan already uses ${formatMoney(row.highestFineMinor, code)}` : null;
  };
  const changed = Object.keys(draft).filter((code) => parseAmount(draft[code]) !== data.find((r) => r.code === code)?.limitMinor);
  const broken = changed.some(problemOf);

  const save = async () => {
    setSaving(true);
    try {
      await absenceCreditsApi.admin.saveLimits(Object.fromEntries(changed.map((code) => [code, parseAmount(draft[code])!])));
      await invalidate(qk.absence.all);
      setDraft({});
      toast.success('Limits saved');
    } catch (e) { toast.error(extractApiErrorMessage(e, 'The limits were not saved. Please try again.')); }
    finally { setSaving(false); }
  };

  return (
    <form className="max-w-2xl space-y-4" onSubmit={(e) => { e.preventDefault(); if (changed.length && !broken && !saving) void save(); }}>
      <p className="text-sm text-muted-foreground">The most a mentor may charge for one missed review. Each clan uses one currency.{!canEdit && ' Only a workspace admin can change these.'}</p>
      <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
        {data.map((r) => {
          const problem = r.code in draft ? problemOf(r.code) : null;
          return (
            <li key={r.code} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-40 flex-1">
                <p className="text-sm font-medium text-foreground">{r.name}</p>
                <p className={`text-xs ${problem ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`} role={problem ? 'alert' : undefined}>
                  {problem || (r.clans ? `${r.clans} ${r.clans === 1 ? 'clan' : 'clans'}, highest fine ${formatMoney(r.highestFineMinor, r.code)}` : 'No clan uses this yet')}
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">{r.code}
                <input value={draft[r.code] ?? amountText(r.limitMinor)} disabled={!canEdit} inputMode="decimal" aria-label={`Highest fine in ${r.name}`} aria-invalid={!!problem} onChange={(e) => setDraft((d) => ({ ...d, [r.code]: e.target.value }))} className={`${fieldClass} w-28 text-right`} />
              </label>
            </li>
          );
        })}
      </ul>
      {canEdit && <div className="flex justify-end"><button type="submit" disabled={!changed.length || broken || saving} className={primaryButton}>{saving && <Loader2 className="h-4 w-4 animate-spin" />}Save limits</button></div>}
    </form>
  );
}
