'use client';

import { useState } from 'react';
import { ExternalLink, ImageIcon, Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Person } from '@/components/shared/Person';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/context/AuthContext';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { AbsencePayment, MentorAbsenceView, PaymentAccount } from '@/lib/types/absence-credits';
import { formatMoney } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { fieldClass, primaryButton, quietButton } from './AbsenceParts';

const shortDay = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
export const sentOn = (at: string) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const finesText = (payment: AbsencePayment) => `${payment.items.length === 1 ? '1 fine' : `${payment.items.length} fines`}: ${payment.items.map((i) => shortDay(i.sessionDate)).join(', ')}`;

/** The payment screenshot, fetched only when asked for: the link to it works for a few minutes. */
export function Screenshot({ load }: { load: () => Promise<string> }) {
  const [state, setState] = useState<'closed' | 'loading' | 'failed' | 'open'>('closed');
  const [url, setUrl] = useState('');
  const open = async () => {
    setState('loading');
    try { setUrl(await load()); setState('open'); } catch { setState('failed'); }
  };
  if (state === 'closed' || state === 'failed') {
    return (
      <div>
        <button type="button" onClick={open} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"><ImageIcon className="h-4 w-4" aria-hidden />View screenshot</button>
        {state === 'failed' && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">The screenshot could not be opened. Please try again.</p>}
      </div>
    );
  }
  if (state === 'loading') return <Skeleton className="h-64 w-full rounded-xl" />;
  return (
    <div className="space-y-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Payment screenshot" onError={() => setState('failed')} className="max-h-[28rem] w-full rounded-xl border border-border bg-muted object-contain" />
      <div className="flex gap-4 text-sm font-medium text-brand-700">
        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:underline"><ExternalLink className="h-4 w-4" aria-hidden />Full size</a>
        <button type="button" onClick={() => setState('closed')} className="hover:underline">Hide</button>
      </div>
    </div>
  );
}

/** One payment somebody sent, with everything needed to compare it with the bank app, and the two answers. */
export function PaymentToConfirm({ payment, scope, canManage = true, showPerson = false }: {
  payment: AbsencePayment; scope: 'mentor' | 'admin'; canManage?: boolean; showPerson?: boolean;
}) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const { user } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const { id, clanId, menteeId, menteeName } = payment;
  const money = formatMoney(payment.amountMinor, payment.currency);
  const api = absenceCreditsApi[scope];

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast.success(done); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Nothing was saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(null); }
  };
  const accept = async () => {
    if (!await confirm({
      title: `Did ${money} arrive?`,
      description: `Check your bank or wallet app first, because a screenshot can be edited. This marks ${payment.items.length === 1 ? 'the fine' : `all ${payment.items.length} fines`} as paid and tells ${menteeName}.${scope === 'mentor' ? ' Only an admin can undo it.' : ''}`,
      confirmLabel: 'Yes, it arrived',
    })) return;
    await run('confirm', () => api.confirmPayment(clanId, menteeId, id), `${money} confirmed`);
  };

  return (
    <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/50 p-4 dark:border-amber-500/30 dark:bg-amber-500/5">
      <div className="flex items-start justify-between gap-3">
        {showPerson ? <Person size="md" person={{ name: menteeName, avatarUrl: payment.menteeAvatarUrl }} secondary={`Sent ${sentOn(payment.createdAt)}`} />
          : <div><p className="text-sm font-semibold text-foreground">Payment to confirm</p><p className="text-xs text-muted-foreground">Sent {sentOn(payment.createdAt)}</p></div>}
        <span className="shrink-0 text-lg font-semibold text-foreground tabular-nums">{money}</span>
      </div>
      <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Transaction ID</dt><dd className="break-all font-medium text-foreground">{payment.reference}</dd>
        {payment.paidTo && <><dt className="text-muted-foreground">Paid to</dt><dd className="text-foreground">{payment.paidTo}</dd></>}
        <dt className="text-muted-foreground">For</dt><dd className="text-foreground">{finesText(payment)}</dd>
      </dl>
      {canManage && <Screenshot load={() => api.paymentProof(clanId, menteeId, id)} />}
      {!canManage ? null : user?.id === menteeId ? (
        <p className="text-sm text-muted-foreground">This is your own payment, so someone else has to confirm it.</p>
      ) : rejecting ? (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-foreground">
            What is wrong?
            <textarea autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} placeholder={`${menteeName} will see this`} className={`${fieldClass} mt-1.5 font-normal`} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRejecting(false)} className={quietButton}>Cancel</button>
            <button type="button" disabled={!reason.trim() || busy !== null} className={primaryButton} onClick={() => run('reject', () => api.rejectPayment(clanId, menteeId, id, reason.trim()), `${menteeName} was told`)}>
              {busy === 'reject' && <Loader2 className="h-4 w-4 animate-spin" />}Reject
            </button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setRejecting(true)} disabled={busy !== null} className={quietButton}>Reject</button>
          <button type="button" onClick={accept} disabled={busy !== null} className={primaryButton}>{busy === 'confirm' && <Loader2 className="h-4 w-4 animate-spin" />}Confirm payment</button>
        </div>
      )}
    </div>
  );
}

/** The mentor's Payments tab: what is waiting for an answer, and where mentees send the money. */
export function PaymentsTab({ view, readOnly }: { view: MentorAbsenceView; readOnly: boolean }) {
  return (
    <div className="space-y-8">
      <section>
        <h3 className="mb-3 text-sm font-semibold text-foreground">To confirm</h3>
        {!view.payments.length ? (
          <p className="rounded-2xl border border-border px-4 py-6 text-center text-sm text-muted-foreground">No payments are waiting. When a mentee sends one, it appears here with their screenshot.</p>
        ) : <div className="space-y-3">{view.payments.map((p) => <PaymentToConfirm key={p.id} payment={p} scope="mentor" showPerson />)}</div>}
      </section>
      <PaymentDetails key={JSON.stringify(view.payTo)} view={view} readOnly={readOnly} />
    </div>
  );
}

const BLANK: PaymentAccount = { id: '', label: '', accountName: '', accountNumber: '' };
const NUMBER = /^[A-Za-z0-9+ -]{4,40}$/;

function PaymentDetails({ view, readOnly }: { view: MentorAbsenceView; readOnly: boolean }) {
  const invalidate = useInvalidate();
  const saved = view.payTo!;
  const [editing, setEditing] = useState(false);
  const [accounts, setAccounts] = useState<PaymentAccount[]>(saved.accounts.length ? saved.accounts : [BLANK]);
  const [note, setNote] = useState(saved.note);
  const [busy, setBusy] = useState(false);
  const set = (index: number, field: keyof PaymentAccount, value: string) => setAccounts((now) => now.map((a, i) => (i === index ? { ...a, [field]: value } : a)));
  const filled = accounts.map((a) => ({ ...a, label: a.label.trim(), accountName: a.accountName.trim(), accountNumber: a.accountNumber.trim() }));
  const problem = filled.some((a) => !a.label || !a.accountName || !a.accountNumber) ? 'Fill in all three fields'
    : filled.some((a) => !NUMBER.test(a.accountNumber)) ? 'An account number can only have letters, numbers, spaces, dashes and +' : null;

  if (!editing) {
    return (
      <section>
        <h3 className="mb-1 text-sm font-semibold text-foreground">Where mentees pay</h3>
        <p className="mb-3 text-sm text-muted-foreground">Only mentees of {view.clan.name} who owe a fine can see this.</p>
        {saved.accounts.length > 0 && (
          <ul className="mb-3 divide-y divide-border rounded-2xl border border-border">
            {saved.accounts.map((a) => (
              <li key={a.id} className="px-4 py-3 text-sm">
                <p className="text-muted-foreground">{a.label}</p>
                <p className="break-all font-medium text-foreground">{a.accountNumber}</p>
                <p className="text-foreground">{a.accountName}</p>
              </li>
            ))}
          </ul>
        )}
        {saved.note && <p className="mb-3 whitespace-pre-line break-words text-sm text-foreground">{saved.note}</p>}
        <button type="button" disabled={readOnly} onClick={() => setEditing(true)} className={saved.accounts.length ? quietButton : primaryButton}>{saved.accounts.length ? 'Change' : 'Add payment details'}</button>
      </section>
    );
  }

  const save = async () => {
    setBusy(true);
    try {
      await absenceCreditsApi.mentor.savePaymentDetails(view.clan.id, { accounts: filled, note: note.trim() });
      toast.success('Payment details saved');
      setEditing(false);
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Nothing was saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(false); }
  };

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) void save(); }}>
      <div>
        <h3 className="mb-1 text-sm font-semibold text-foreground">Where mentees pay</h3>
        <p className="text-sm text-muted-foreground">Use the number people send money to. Never enter a card number, PIN or password.</p>
      </div>
      {accounts.map((a, i) => (
        <fieldset key={i} className="space-y-3 rounded-2xl border border-border p-4">
          <legend className="sr-only">Account {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium text-foreground">Bank or wallet
              <input value={a.label} onChange={(e) => set(i, 'label', e.target.value)} maxLength={40} placeholder="JazzCash" className={`${fieldClass} mt-1.5 font-normal`} /></label>
            <label className="block text-sm font-medium text-foreground">Account name
              <input value={a.accountName} onChange={(e) => set(i, 'accountName', e.target.value)} maxLength={80} placeholder="As the bank shows it" autoComplete="off" className={`${fieldClass} mt-1.5 font-normal`} /></label>
          </div>
          <label className="block text-sm font-medium text-foreground">Account number or IBAN
            <input value={a.accountNumber} onChange={(e) => set(i, 'accountNumber', e.target.value)} maxLength={40} autoComplete="off" className={`${fieldClass} mt-1.5 font-normal`} /></label>
          <button type="button" onClick={() => setAccounts((now) => now.filter((_, at) => at !== i))} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><Trash2 className="h-4 w-4" aria-hidden />Remove</button>
        </fieldset>
      ))}
      {accounts.length < view.maxPaymentAccounts && (
        <button type="button" onClick={() => setAccounts((now) => [...now, BLANK])} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"><Plus className="h-4 w-4" aria-hidden />{accounts.length ? 'Add another account' : 'Add an account'}</button>
      )}
      <label className="block text-sm font-medium text-foreground">Note (optional)
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} placeholder="For example: write your name in the payment message" className={`${fieldClass} mt-1.5 font-normal`} /></label>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && <p className="mr-auto text-xs text-muted-foreground">{problem}</p>}
        <button type="button" disabled={busy} onClick={() => { setAccounts(saved.accounts.length ? saved.accounts : [BLANK]); setNote(saved.note); setEditing(false); }} className={quietButton}>Cancel</button>
        <button type="submit" disabled={!!problem || busy} className={primaryButton}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Save</button>
      </div>
    </form>
  );
}
