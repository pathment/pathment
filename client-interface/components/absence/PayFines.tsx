'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ImagePlus, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { AbsencePayment, MyAbsenceClan, PaymentAccount } from '@/lib/types/absence-credits';
import { formatDay, formatMoney, payableFines } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { fieldClass, Pill, primaryButton, quietButton } from './AbsenceParts';
import { finesText, Screenshot, sentOn } from './AbsencePayments';

const MAX_BYTES = 8 * 1024 * 1024;

/** Where to send the money, and the proof that it was sent. Nothing at all when there is no fine to pay. */
export function PayFines({ clan }: { clan: MyAbsenceClan }) {
  const waiting = clan.payments.find((p) => p.status === 'waiting');
  const [wanted, setWanted] = useState('');
  const { currencies, currency, fines } = payableFines(clan.charges, wanted);
  const [paying, setPaying] = useState(false);
  if (waiting) return <WaitingPayment payment={waiting} more={fines.length > waiting.items.length} />;
  if (!fines.length) return null;

  const total = fines.reduce((sum, c) => sum + c.amountMinor, 0);
  const last = clan.payments[0];
  const accounts = clan.payTo?.accounts || [];
  const refund = clan.charges.some((c) => c.kind === 'refund' && c.status === 'open');

  return (
    <section aria-label="Pay your fines" className="space-y-5 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="font-semibold text-foreground">Pay your {fines.length === 1 ? 'fine' : 'fines'}</h2>
        <div className="flex items-center gap-3">
          {currencies.length > 1 && <SelectMenu className="w-28" value={currency} onChange={setWanted} options={currencies.map((c) => ({ value: c, label: c }))} ariaLabel="Currency" />}
          <span className="text-lg font-semibold text-foreground tabular-nums">{formatMoney(total, currency)}</span>
        </div>
      </div>
      {last?.status === 'rejected' && (
        <div role="status" className="space-y-1 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 dark:bg-red-500/10 dark:text-red-300">
          <p>Your payment of {formatMoney(last.amountMinor, last.currency)} (transaction {last.reference}) was not confirmed. You can send it again below.</p>
          <p className="break-words font-medium">Reason: {last.reason}</p>
        </div>
      )}
      {refund && <p className="text-sm text-muted-foreground">You also have money to get back. Ask your mentor to settle both together, so you only pay the difference.</p>}
      {!accounts.length ? (
        <p className="text-sm text-muted-foreground">Your mentor has not added payment details yet. Message them to ask how to pay.</p>
      ) : (
        <>
          <div>
            <p className="mb-2 text-sm text-muted-foreground">Send the money to {accounts.length === 1 ? 'this account' : 'one of these accounts'}. It goes straight there, not through Pathment.</p>
            <ul className="grid gap-3 sm:grid-cols-2">{accounts.map((a) => <Account key={a.id} account={a} />)}</ul>
            {clan.payTo?.note && <p className="mt-3 whitespace-pre-line break-words text-sm text-foreground">{clan.payTo.note}</p>}
          </div>
          {paying ? <ProofForm key={currency} clan={clan} fines={fines} currency={currency} accounts={accounts} onClose={() => setPaying(false)} />
            : <button type="button" onClick={() => setPaying(true)} className={primaryButton}>I have paid</button>}
        </>
      )}
    </section>
  );
}

function Account({ account }: { account: PaymentAccount }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(account.accountNumber); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { toast.error('Could not copy. Select the number and copy it yourself.'); }
  };
  return (
    <li className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <p className="text-muted-foreground">{account.label}</p>
        <p className="break-all text-base font-semibold text-foreground">{account.accountNumber}</p>
        <p className="break-words text-foreground">{account.accountName}</p>
      </div>
      <button type="button" onClick={copy} aria-label={`Copy the ${account.label} number`} className={`${quietButton} shrink-0 px-3 py-2`}>
        {copied ? <><Check className="h-4 w-4" />Copied</> : <><Copy className="h-4 w-4" />Copy</>}
      </button>
    </li>
  );
}

function ProofForm({ clan, fines, currency, accounts, onClose }: {
  clan: MyAbsenceClan; fines: MyAbsenceClan['charges']; currency: string; accounts: PaymentAccount[]; onClose: () => void;
}) {
  const invalidate = useInvalidate();
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [accountId, setAccountId] = useState(accounts.length === 1 ? accounts[0].id : '');
  const [reference, setReference] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileProblem, setFileProblem] = useState('');
  const [busy, setBusy] = useState(false);
  /** The same form sent again keeps its key, so a lost reply never sends two payments. */
  const attempt = useRef({ signature: '', key: '' });
  const picker = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const chosen = fines.filter((c) => !unticked.has(c.id));
  const total = chosen.reduce((sum, c) => sum + c.amountMinor, 0);
  const missing = !chosen.length ? 'Choose the fines you paid' : !accountId ? 'Choose where you sent it'
    : reference.trim().length < 4 ? 'Enter the transaction ID' : !file ? 'Attach the screenshot' : null;

  const choose = (picked: File | undefined) => {
    if (!picked) return;
    const problem = !['image/png', 'image/jpeg'].includes(picked.type) ? 'Choose a PNG or JPG image.' : picked.size > MAX_BYTES ? 'That image is over 8 MB. Please choose a smaller one.' : '';
    setFileProblem(problem);
    if (!problem) setFile(picked);
  };
  const send = async () => {
    if (missing || busy || !file) return;
    const chargeIds = chosen.map((c) => c.id);
    const signature = [...chargeIds, total, accountId, reference.trim(), file.name, file.size, file.lastModified].join('|');
    if (attempt.current.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    setBusy(true);
    try {
      await absenceCreditsApi.mentee.sendPayment({ clanId: clan.clanId, chargeIds, expectedMinor: total, reference: reference.trim(), accountId, requestKey: attempt.current.key, screenshot: file });
      toast.success('Sent. You will be told when it is confirmed.');
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Nothing was sent. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(false); }
  };

  return (
    <form className="space-y-4 border-t border-border pt-5" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {fines.length > 1 && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-foreground">Which fines did you pay?</legend>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {fines.map((c) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
                  <input type="checkbox" checked={!unticked.has(c.id)} className="h-4 w-4 accent-brand-600" onChange={() => setUnticked((now) => { const next = new Set(now); if (!next.delete(c.id)) next.add(c.id); return next; })} />
                  <span className="flex-1 text-foreground">{formatDay(c.sessionDate)}</span>
                  <span className="text-foreground tabular-nums">{formatMoney(c.amountMinor, c.currency)}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {accounts.length > 1 && (
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">Where did you send it?</p>
            <SelectMenu value={accountId} onChange={setAccountId} placeholder="Choose an account" ariaLabel="Where did you send it" options={accounts.map((a) => ({ value: a.id, label: `${a.label} · ${a.accountNumber}` }))} />
          </div>
        )}
        <label className="block text-sm font-medium text-foreground">Transaction ID
          <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} autoComplete="off" placeholder="From your payment receipt" className={`${fieldClass} mt-1.5 font-normal`} />
        </label>
      </div>
      <div>
        <p className="mb-1.5 text-sm font-medium text-foreground">Payment screenshot</p>
        <input ref={picker} type="file" accept="image/png,image/jpeg" className="sr-only" aria-label="Payment screenshot" tabIndex={-1} onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
        <button type="button" onClick={() => picker.current?.click()} className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border px-4 py-3 text-left text-sm hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {file ? <img src={preview} alt="" className="h-16 w-12 shrink-0 rounded-md border border-border object-cover" /> : <ImagePlus className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="min-w-0 flex-1"><span className="block truncate text-foreground">{file ? file.name : 'Choose an image'}</span><span className="block text-xs text-muted-foreground">{file ? 'Click to choose another' : 'PNG or JPG, up to 8 MB. Only the people who confirm payments can see it.'}</span></span>
        </button>
        {fileProblem && <p role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">{fileProblem}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {missing && <p className="mr-auto text-xs text-muted-foreground">{missing}</p>}
        <button type="button" onClick={onClose} disabled={busy} className={quietButton}>Cancel</button>
        <button type="submit" disabled={!!missing || busy} className={primaryButton}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Send {formatMoney(total, currency)} for confirmation</button>
      </div>
    </form>
  );
}

function WaitingPayment({ payment, more }: { payment: AbsencePayment; more: boolean }) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const withdraw = async () => {
    if (!await confirm({ title: 'Withdraw this payment?', description: 'Do this only if something in it is wrong. Your screenshot is deleted, the fines stay unpaid, and you can send it again.', confirmLabel: 'Withdraw' })) return;
    setBusy(true);
    try { await absenceCreditsApi.mentee.withdrawPayment(payment.id); toast.success('Withdrawn'); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'That did not work. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(false); }
  };
  return (
    <section aria-label="Your payment" className="space-y-3 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold text-foreground">You sent {formatMoney(payment.amountMinor, payment.currency)}</h2>
        <Pill tone="warn">Waiting for confirmation</Pill>
      </div>
      <p className="text-sm text-muted-foreground">
        Sent {sentOn(payment.createdAt)}{payment.paidTo && `, to ${payment.paidTo}`}. Transaction ID {payment.reference}. {finesText(payment)}. You will be told when your mentor confirms it.{more && ' You can pay the rest after that.'}
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1"><Screenshot load={() => absenceCreditsApi.mentee.paymentProof(payment.id)} /></div>
        <button type="button" onClick={withdraw} disabled={busy} className="text-sm text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50">Withdraw</button>
      </div>
    </section>
  );
}
