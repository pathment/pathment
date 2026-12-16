'use client';

import { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar } from '@/components/shared/Avatar';
import { ErrorState } from '@/components/shared/ErrorState';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, STALE, useApiQuery, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import { mentorApi } from '@/lib/services/mentor-api';
import type { AbsenceCharge, AbsenceMethod, AbsencePersonDetail } from '@/lib/types/absence-credits';
import {
  formatBalance, formatDay, formatMoney, formatTotals, inRange, METHOD_LABELS, PERIOD_OPTIONS, periodRange, type AbsencePeriod,
} from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { PaymentToConfirm, Screenshot } from './AbsencePayments';
import { ChargeStatus, fieldClass, Pill, primaryButton, quietButton, RowsSkeleton } from './AbsenceParts';

const MARK = {
  present: { label: 'Present', className: 'bg-emerald-500' },
  excused: { label: 'Excused', className: 'bg-amber-400' },
  absent: { label: 'Absent', className: 'bg-red-500' },
  none: { label: 'Not marked', className: 'bg-slate-300 dark:bg-slate-600' },
} as const;

/**
 * One person in one clan: what is open, what was settled, and the record of
 * both. The mentor's drawer and the admin's drawer show this same panel; only
 * an admin can undo a payment, and only a mentor can excuse (it is a mark on
 * their own review).
 */
export function AbsencePersonPanel({ scope, clanId, menteeId, canManage = true, onExcused }: {
  scope: 'mentor' | 'admin';
  clanId: string;
  menteeId: string;
  canManage?: boolean;
  onExcused?: () => void;
}) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState<string | null>(null);
  const { data, loading, error, refetch } = useApiQuery({
    queryKey: qk.absence.person(scope, clanId, menteeId),
    queryFn: () => absenceCreditsApi[scope].person(clanId, menteeId),
    staleTime: STALE.short,
    errorMessage: 'Could not load this record',
  });

  if (loading) return <RowsSkeleton />;
  if (error || !data) return <ErrorState message={error || undefined} onRetry={refetch} />;

  /** Every action ends the same way: say what happened, then re-read from the server, even after a refusal. */
  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Nothing was saved. Please try again.'));
      return false;
    } finally {
      await invalidate(qk.absence.all);
      setBusy(null);
    }
  };

  const excuse = async (charge: AbsenceCharge) => {
    const refund = charge.status === 'settled';
    if (!await confirm({
      title: `Excuse ${data.person.name} on ${formatDay(charge.sessionDate)}?`,
      description: refund
        ? `This was already paid, so ${formatMoney(charge.amountMinor, charge.currency)} will be listed as money to give back.`
        : 'The mark on that review becomes Excused and the absence no longer counts.',
      confirmLabel: 'Excuse',
    })) return;
    if (await run(charge.id, () => mentorApi.setReviewEntry(charge.sessionId!, menteeId, { attendance: 'excused' }), 'Excused')) onExcused?.();
  };

  const undo = async (settlement: AbsencePersonDetail['settlements'][number]) => {
    if (!await confirm({
      title: 'Undo this payment?',
      description: `${settlement.items.length === 1 ? 'Its item becomes' : `Its ${settlement.items.length} items become`} open again and ${data.person.name} is told. The payment stays in the record, marked as undone.`,
      confirmLabel: 'Undo payment',
    })) return;
    await run(settlement.id, () => absenceCreditsApi.admin.undo(clanId, menteeId, settlement.id), 'Payment undone');
  };

  const history = data.charges.filter((c) => c.status !== 'open');

  return (
    <div className="space-y-7">
      <div className="flex items-center gap-4">
        <Avatar name={data.person.name} src={data.person.avatarUrl} size="lg" className="shrink-0" />
        <p className="text-sm text-muted-foreground">New credits on {formatDay(data.renewsOn)}.<br />Counting since {formatDay(data.settings.startedOn)}.</p>
      </div>
      <dl className="grid grid-cols-3 gap-3">
        <Fact label="Owed now" value={formatBalance(data.person.owed, 'to give back')} />
        <Fact label="Credits left" value={`${data.person.creditsLeft} of ${data.settings.freeCredits}`} />
        <Fact label="Collected" value={formatTotals(data.person.collected)} />
      </dl>

      {data.reviews.length > 0 && (
        <section aria-label="Last reviews">
          <h3 className="mb-2 text-sm font-semibold text-foreground">Last {data.reviews.length === 1 ? 'review' : `${data.reviews.length} reviews`}</h3>
          <ul className="flex flex-wrap gap-2">
            {data.reviews.map((r) => {
              const mark = MARK[r.attendance || 'none'];
              return (
                <li key={r.sessionId} className="flex items-center gap-1.5 rounded-lg border border-border px-2 py-1 text-xs text-muted-foreground">
                  <span className={`h-2 w-2 rounded-full ${mark.className}`} aria-hidden />
                  {new Date(`${r.sessionDate}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · {mark.label}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {data.waitingPayment && <PaymentToConfirm payment={data.waitingPayment} scope={scope} canManage={canManage} />}

      <OpenCharges
        key={menteeId} data={data} scope={scope} clanId={clanId} canManage={canManage} busy={busy} run={run} onExcuse={excuse}
      />

      {data.settlements.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-foreground">Payments</h3>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {data.settlements.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className={`font-medium ${s.undoneAt ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                    {s.amountMinor === 0 ? 'Settled, no money' : s.amountMinor < 0 ? `${formatMoney(-s.amountMinor, s.currency)} given back` : formatMoney(s.amountMinor, s.currency)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {new Date(s.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · {s.amountMinor !== 0 && `${METHOD_LABELS[s.method]} · `}{s.items.length} {s.items.length === 1 ? 'item' : 'items'} · {s.recordedBy}
                  </p>
                  {s.payment && <p className="break-all text-xs text-muted-foreground">Transaction {s.payment.reference}{s.payment.paidTo && `, to ${s.payment.paidTo}`}</p>}
                </div>
                {s.undoneAt && <Pill tone="quiet">Undone</Pill>}
                {scope === 'admin' && canManage && s.canUndo && (
                  <button type="button" onClick={() => undo(s)} disabled={busy !== null} className="text-sm font-medium text-brand-700 hover:underline disabled:opacity-50">
                    {busy === s.id ? 'Undoing…' : 'Undo'}
                  </button>
                )}
                {s.payment && canManage && <div className="w-full"><Screenshot load={() => absenceCreditsApi[scope].paymentProof(clanId, menteeId, s.payment!.id)} /></div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {history.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-foreground">Past absences</h3>
          <ul className="divide-y divide-border rounded-2xl border border-border">
            {history.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="text-foreground">{formatDay(c.sessionDate)}</p>
                  {(c.amountMinor !== 0 || c.reason) && (
                    <p className="text-xs text-muted-foreground">{[c.amountMinor !== 0 && formatMoney(c.amountMinor, c.currency), c.reason].filter(Boolean).join(' · ')}</p>
                  )}
                </div>
                <ChargeStatus charge={c} />
                {scope === 'mentor' && canManage && c.active && c.kind === 'absence' && c.sessionId && (
                  <button type="button" onClick={() => excuse(c)} disabled={busy !== null} className="text-sm font-medium text-brand-700 hover:underline disabled:opacity-50">Excuse</button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.activity.length > 0 && (
        <details className="rounded-2xl border border-border px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-foreground">Activity</summary>
          <ul className="mt-3 space-y-3">
            {data.activity.map((e) => (
              <li key={e.id} className="text-sm">
                <p className="text-foreground">{e.text}</p>
                <p className="text-xs text-muted-foreground">{e.actorName} · {new Date(e.createdAt).toLocaleString()}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-border px-3 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-sm font-semibold text-foreground tabular-nums">{value}</dd>
    </div>
  );
}

/** Choose which open amounts to settle. Everything in the period is ticked to start with. */
function OpenCharges({ data, scope, clanId, canManage, busy, run, onExcuse }: {
  data: AbsencePersonDetail;
  scope: 'mentor' | 'admin';
  clanId: string;
  canManage: boolean;
  busy: string | null;
  run: (key: string, work: () => Promise<unknown>, done: string) => Promise<boolean>;
  onExcuse: (charge: AbsenceCharge) => void;
}) {
  const confirm = useConfirm();
  const [period, setPeriod] = useState<AbsencePeriod>('start');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [method, setMethod] = useState<AbsenceMethod>('cash');
  const [wantedCurrency, setWantedCurrency] = useState('');
  const [waiving, setWaiving] = useState(false);
  const [reason, setReason] = useState('');
  /** The same choice retried keeps its key, so a lost reply can never record a payment twice. */
  const attempt = useRef({ signature: '', key: '' });

  const menteeId = data.person.menteeId;
  const allOpen = data.charges.filter((c) => c.status === 'open');
  if (!allOpen.length) {
    return <p className="rounded-2xl border border-border px-4 py-5 text-center text-sm text-muted-foreground">Nothing is open for {data.person.name}.</p>;
  }

  const currencies = [...new Set(allOpen.map((c) => c.currency))];
  const currency = currencies.includes(wantedCurrency) ? wantedCurrency : currencies[0];
  const range = periodRange(period, custom);
  const shown = allOpen.filter((c) => c.currency === currency && inRange(c.sessionDate, range));
  // Money they already sent has to be answered first, so these cannot be settled by hand as well.
  const sent = new Set(data.waitingPayment?.items.map((i) => i.chargeId));
  const selected = shown.filter((c) => !unticked.has(c.id) && !sent.has(c.id));
  const total = selected.reduce((sum, c) => sum + c.amountMinor, 0);
  const hasRefund = selected.some((c) => c.kind === 'refund');
  const ids = selected.map((c) => c.id);
  // A refund and a fine can cancel out: there is nothing to collect, but both still need closing.
  const settleLabel = total === 0 ? 'Settle' : total < 0 ? 'Record refund' : 'Mark collected';

  const toggle = (id: string) => setUnticked((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const settle = async () => {
    const money = formatMoney(Math.abs(total), currency);
    if (!await confirm({
      title: total === 0 ? 'Settle these with no money?' : total < 0 ? `Record ${money} given back?` : `Record ${money} as collected?`,
      description: `${selected.length} ${selected.length === 1 ? 'item' : 'items'} for ${data.person.name}${total === 0 ? ' cancel each other out' : `, ${METHOD_LABELS[method].toLowerCase()}`}. They get an email about it.${scope === 'mentor' ? ' Only an admin can undo this.' : ''}`,
      confirmLabel: settleLabel,
    })) return;
    const signature = [...ids].sort().join() + total + method;
    if (attempt.current.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    const ok = await run('settle', () => absenceCreditsApi[scope].settle(clanId, menteeId, {
      chargeIds: ids, expectedMinor: total, method, requestKey: attempt.current.key,
    }), total === 0 ? 'Settled' : total < 0 ? `${money} recorded as given back` : `${money} recorded as collected`);
    if (ok) { attempt.current = { signature: '', key: '' }; setUnticked(new Set()); }
  };

  const waive = async () => {
    const ok = await run('waive', () => absenceCreditsApi[scope].waive(clanId, menteeId, { chargeIds: ids, reason: reason.trim() }), 'Waived');
    if (ok) { setWaiving(false); setReason(''); setUnticked(new Set()); }
  };

  return (
    <section aria-label="Open amounts">
      <h3 className="mb-2 text-sm font-semibold text-foreground">Open</h3>
      <div className="mb-3 flex flex-wrap gap-2">
        <SelectMenu className="min-w-52 flex-1" value={period} onChange={(v) => setPeriod(v as AbsencePeriod)} options={PERIOD_OPTIONS} ariaLabel="Period" />
        {currencies.length > 1 && (
          <SelectMenu className="w-28" value={currency} onChange={setWantedCurrency} options={currencies.map((c) => ({ value: c, label: c }))} ariaLabel="Currency" />
        )}
      </div>
      {period === 'custom' && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <label className="text-xs text-muted-foreground">From<input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={`${fieldClass} mt-1`} /></label>
          <label className="text-xs text-muted-foreground">To<input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={`${fieldClass} mt-1`} /></label>
        </div>
      )}
      {!shown.length ? <p className="rounded-2xl border border-border px-4 py-5 text-center text-sm text-muted-foreground">Nothing open in this period.</p> : (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {shown.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                {canManage && <input type="checkbox" checked={!unticked.has(c.id) && !sent.has(c.id)} disabled={sent.has(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 shrink-0 accent-brand-600" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-foreground">{formatDay(c.sessionDate)}</span>
                  {sent.has(c.id) && <span className="block text-xs text-muted-foreground">In the payment they sent</span>}
                  {c.kind === 'refund' && <span className="block text-xs text-muted-foreground">Paid, then excused: money to give back</span>}
                </span>
                <span className="shrink-0 font-medium text-foreground tabular-nums">{formatMoney(c.amountMinor, c.currency)}</span>
              </label>
              {scope === 'mentor' && canManage && c.kind === 'absence' && c.sessionId && (
                <button type="button" onClick={() => onExcuse(c)} disabled={busy !== null} className="shrink-0 text-sm font-medium text-brand-700 hover:underline disabled:opacity-50">Excuse</button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && selected.length > 0 && (waiving ? (
        <div className="mt-3 space-y-3 rounded-2xl border border-border p-4">
          <label className="block text-sm font-medium text-foreground">
            Why are you waiving {formatMoney(total, currency)}?
            <textarea autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} placeholder={`${data.person.name} will see this`} className={`${fieldClass} mt-1.5 font-normal`} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setWaiving(false)} className={quietButton}>Cancel</button>
            <button type="button" onClick={waive} disabled={!reason.trim() || busy !== null} className={primaryButton}>{busy === 'waive' && <Loader2 className="h-4 w-4 animate-spin" />}Waive</button>
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-3 rounded-2xl bg-muted/50 p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm text-muted-foreground">{selected.length} selected</span>
            <span className="text-lg font-semibold text-foreground tabular-nums">{total === 0 ? 'Nothing to pay' : total < 0 ? `Give back ${formatMoney(-total, currency)}` : formatMoney(total, currency)}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <SelectMenu className="min-w-40 flex-1" disabled={total === 0} value={method} onChange={(v) => setMethod(v as AbsenceMethod)} options={Object.entries(METHOD_LABELS).map(([value, label]) => ({ value, label }))} ariaLabel="How it was paid" />
            <button type="button" onClick={() => setWaiving(true)} disabled={hasRefund || busy !== null} title={hasRefund ? 'A refund is owed to the mentee, so it cannot be waived' : undefined} className={quietButton}>Waive</button>
            <button type="button" onClick={settle} disabled={busy !== null} className={primaryButton}>{busy === 'settle' && <Loader2 className="h-4 w-4 animate-spin" />}{settleLabel}</button>
          </div>
        </div>
      ))}
    </section>
  );
}
