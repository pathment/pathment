'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar } from '@/components/shared/Avatar';
import { ErrorState } from '@/components/shared/ErrorState';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, STALE, useApiQuery, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { MentorAbsenceView } from '@/lib/types/absence-credits';
import { formatDay, formatMoney, monthsAgo } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { fieldClass, primaryButton, RowsSkeleton } from './AbsenceParts';

const PERIODS = [
  { value: '1', label: 'Last month' },
  { value: '2', label: 'Last 2 months' },
  { value: '3', label: 'Last 3 months' },
  { value: 'custom', label: 'Choose a date' },
];
/** '2026-10-17' → '17 Oct'. Many sit side by side, and the period above says the year. */
const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Fine the reviews missed before the clan turned this on: pick a period, see who owes what, then add it. */
export function EarlierAbsences({ view, onAdded, onAddDetails }: { view: MentorAbsenceView; onAdded: () => void; onAddDetails: () => void }) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const [period, setPeriod] = useState('2');
  const [custom, setCustom] = useState(() => monthsAgo(2));
  const [busy, setBusy] = useState(false);
  const from = period === 'custom' ? custom : monthsAgo(Number(period));
  const clanId = view.clan.id;
  const settings = view.settings!;
  const { data, error, refetch } = useApiQuery({
    queryKey: qk.absence.earlier(clanId, from), queryFn: () => absenceCreditsApi.mentor.earlier(clanId, from),
    enabled: Boolean(from), staleTime: STALE.short, errorMessage: 'Could not load earlier absences',
  });

  const add = async () => {
    if (!data || busy) return;
    const total = formatMoney(data.totalMinor, data.currency);
    if (!await confirm({
      title: `Add ${total} in fines?`,
      description: `${count(data.people.length, 'mentee')} will get an email now with the dates and the amount. You can waive a fine afterwards, and marking somebody excused in the review removes it.`,
      confirmLabel: 'Add fines',
    })) return;
    setBusy(true);
    try {
      await absenceCreditsApi.mentor.addEarlier(clanId, { from, expectedCount: data.count, expectedMinor: data.totalMinor });
      toast.success(`${total} added for ${count(data.count, 'absence')}`);
      await invalidate(qk.absence.all);
      onAdded();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'That did not work. Nothing was added.'));
      await invalidate(qk.absence.all);
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each review marked absent adds {formatMoney(settings.fineMinor, settings.currency)}. No free absence is used: those are for reviews from {formatDay(settings.creditsFrom)} on.
      </p>
      <div className="flex flex-wrap gap-2">
        <SelectMenu className="w-44" value={period} onChange={setPeriod} options={PERIODS} ariaLabel="How far back" />
        {period === 'custom' && <input type="date" value={custom} min={monthsAgo(12)} max={monthsAgo(0)} onChange={(e) => setCustom(e.target.value)} aria-label="Count from" className={`${fieldClass} max-w-44`} />}
      </div>
      {error ? <ErrorState message={error} onRetry={refetch} /> : !from ? null : !data ? <RowsSkeleton /> : !data.count ? (
        <p className="rounded-2xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {data.reviews ? `Nothing to add from ${count(data.reviews, 'review')} since ${formatDay(from)}.` : `No finished reviews since ${formatDay(from)}.`}
        </p>
      ) : (
        <>
          <div className="rounded-2xl bg-muted/50 px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm text-muted-foreground">{count(data.count, 'absence')} in {count(data.reviews, 'review')}</span>
              <span className="font-semibold text-foreground tabular-nums">{formatMoney(data.totalMinor, data.currency)}</span>
            </div>
            {data.unmarked > 0 && <p className="mt-1 text-xs text-muted-foreground">{data.unmarked === 1 ? '1 attendance mark was' : `${data.unmarked} attendance marks were`} left empty in these reviews. Empty never counts as absent.</p>}
          </div>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {data.people.map((p) => (
              <li key={p.menteeId} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={p.name} src={p.avatarUrl} size="md" className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{count(p.dates.length, 'absence')}: {p.dates.map(shortDay).join(', ')}</p>
                </div>
                <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums">{formatMoney(p.amountMinor, data.currency)}</span>
              </li>
            ))}
          </ul>
          {!view.payTo?.accounts.length && (
            <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              You have not said where mentees should pay. <button type="button" onClick={onAddDetails} className="font-medium underline">Add payment details</button> first, so the email can point them to it.
            </p>
          )}
          <div className="sticky bottom-0 -mx-1 bg-card px-1 py-3">
            <button type="button" onClick={add} disabled={busy} className={`${primaryButton} w-full`}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Add {formatMoney(data.totalMinor, data.currency)} in fines</button>
          </div>
        </>
      )}
    </div>
  );
}
