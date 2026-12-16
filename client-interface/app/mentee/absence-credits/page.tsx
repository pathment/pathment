'use client';

import { useState } from 'react';
import { CalendarX2, Coins, Loader2, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { ChargeStatus, fieldClass, LeaveStatus, primaryButton, RowsSkeleton } from '@/components/absence/AbsenceParts';
import { PayFines } from '@/components/absence/PayFines';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { MetricTile } from '@/components/shared/MetricTile';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { PageHeader, TabBar } from '@/components/admin/ui';
import { useClan } from '@/lib/context/ClanContext';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { useMyAbsenceCredits } from '@/lib/hooks/useAbsenceCredits';
import { qk, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { MyAbsenceClan } from '@/lib/types/absence-credits';
import { formatBalance, formatDay, formatMoney } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

export default function MyAbsenceCreditsPage() {
  const { menteeActiveClanId } = useClan();
  const { data, loading, error, refetch } = useMyAbsenceCredits();
  const [picked, setPicked] = useState<string | null>(null);
  const clan = data?.find((c) => c.clanId === (picked || menteeActiveClanId)) || data?.[0];

  return (
    <div>
      <PageHeader title="Absence credits" subtitle="Your free absences, any fines, and asking for leave." />
      {loading ? <RowsSkeleton /> : error ? <ErrorState message={error} onRetry={refetch} /> : !clan ? (
        <EmptyState title="Your clan does not use absence credits" description="There is nothing to track here. If your mentor turns it on, you will be told." />
      ) : (
        <>
          {data!.length > 1 && <TabBar className="mb-6" variant="pill" tabs={data!.map((c) => ({ id: c.clanId, label: c.clanName }))} activeTab={clan.clanId} onChange={setPicked} />}
          <ClanBalance key={clan.clanId} clan={clan} />
        </>
      )}
    </div>
  );
}

function ClanBalance({ clan }: { clan: MyAbsenceClan }) {
  const { settings } = clan;
  const sent = new Set(clan.payments.find((p) => p.status === 'waiting')?.items.map((i) => i.chargeId));
  const absences = clan.charges.filter((c) => c.kind === 'absence' && c.active).length;
  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricTile label="Credits left" value={clan.creditsLeft} icon={Coins} tone={2} hint={clan.counting ? `${settings.freeCredits} each quarter. New ones on ${formatDay(clan.renewsOn)}` : 'Not counting in this clan now'} />
        <MetricTile label="You owe" value={<span className="text-2xl">{formatBalance(clan.owed, 'to get back')}</span>} icon={Wallet} tone={1} hint={sent.size ? 'Until your payment is confirmed' : 'Your mentor confirms each payment'} />
        <MetricTile label="Absences counted" value={absences} icon={CalendarX2} tone={0} hint={`Since ${formatDay(settings.startedOn)}`} />
      </div>
      {clan.counting && (
        <p className="text-sm text-muted-foreground">
          In {clan.clanName}, {settings.freeCredits === 0 ? 'there are no free absences' : `${settings.freeCredits} missed ${settings.freeCredits === 1 ? 'review is' : 'reviews are'} free each quarter`}. After that each one adds {formatMoney(settings.fineMinor, settings.currency)}. Approved leave is always free.
        </p>
      )}
      <PayFines clan={clan} />
      <div className="grid gap-8 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 font-semibold text-foreground">Your absences</h2>
          {!clan.charges.length ? <p className="rounded-2xl border border-border bg-card px-5 py-8 text-center text-sm text-muted-foreground">You have not missed a review since this started.</p> : (
            <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
              {clan.charges.map((c) => (
                <li key={c.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="text-foreground">{formatDay(c.sessionDate)}</p>
                    {c.reason && <p className="break-words text-xs text-muted-foreground">{c.reason}</p>}
                  </div>
                  {c.amountMinor !== 0 && <span className="font-medium text-foreground tabular-nums">{formatMoney(c.amountMinor, c.currency)}</span>}
                  <ChargeStatus charge={c} sent={sent.has(c.id)} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted-foreground">Think one is wrong? Message your mentor. They can correct the review.</p>
        </section>
        <Leave clan={clan} />
      </div>
    </div>
  );
}

function Leave({ clan }: { clan: MyAbsenceClan }) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const day = clan.leaveDates.includes(date) ? date : '';

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast.success(done); setDate(''); setReason(''); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'That was not saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(null); }
  };

  return (
    <section>
      <h2 className="mb-3 font-semibold text-foreground">Ask for leave</h2>
      {clan.counting && (clan.leaveDates.length ? (
        <form
          className="mb-4 space-y-3 rounded-2xl border border-border bg-card p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!day || !reason.trim() || busy) return;
            void run('ask', () => absenceCreditsApi.mentee.requestLeave({ clanId: clan.clanId, sessionDate: day, reason: reason.trim() }), 'Your mentor has been asked');
          }}
        >
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">Which review?</p>
            <SelectMenu value={day} onChange={setDate} placeholder="Choose a date" ariaLabel="Which review" options={clan.leaveDates.map((d) => ({ value: d, label: formatDay(d) }))} />
          </div>
          <label className="block text-sm font-medium text-foreground">
            Reason
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder="Your mentor will read this" className={`${fieldClass} mt-1.5 font-normal`} />
          </label>
          <button type="submit" disabled={!day || !reason.trim() || busy !== null} className={primaryButton}>{busy === 'ask' && <Loader2 className="h-4 w-4 animate-spin" />}Ask for leave</button>
        </form>
      ) : <p className="mb-4 rounded-2xl border border-border bg-card px-5 py-6 text-center text-sm text-muted-foreground">There are no coming reviews to choose from.</p>)}
      {clan.leave.length > 0 && (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
          {clan.leave.map((l) => (
            <li key={l.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="text-foreground">{formatDay(l.sessionDate)}</p>
                <p className="break-words text-xs text-muted-foreground">{l.reason}</p>
              </div>
              {l.status === 'pending' && (
                <button
                  type="button" disabled={busy !== null} className="text-sm font-medium text-brand-700 hover:underline disabled:opacity-50"
                  onClick={async () => { if (await confirm({ title: 'Withdraw this request?', confirmLabel: 'Withdraw' })) await run(l.id, () => absenceCreditsApi.mentee.cancelLeave(l.id), 'Request withdrawn'); }}
                >Withdraw</button>
              )}
              <LeaveStatus status={l.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
