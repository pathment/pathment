'use client';

import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Loader2, Send } from 'lucide-react';
import { applicationApi } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { parseEmails } from '@/lib/utils/email-list';

const COPY_MAX = 10;
const s = (n: number) => (n === 1 ? '' : 's');

interface SendResult {
  sent: { warning?: string }[];
  skipped: { email?: string; reason: string }[];
  copied?: { email: string; warning?: string }[];
}

/**
 * Send the chosen applicants their assessment: each gets the one for their
 * level, by email, with a fresh private link. Says what happened to each, and
 * can email one summary of the send to other people.
 */
export function SendAssessmentButton({ cohortId, applicationIds, onDone }: { cohortId: string; applicationIds: string[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState('');
  const n = applicationIds.length;
  if (!n) return null;

  const { emails, invalid } = parseEmails(copy);
  const problem = invalid.length ? `Check this address: ${invalid[0]}` : emails.length > COPY_MAX ? `Add at most ${COPY_MAX} addresses` : null;
  const close = () => { if (!busy) setOpen(false); };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    try {
      const res: { data?: SendResult } = await applicationApi.sendAssessment(cohortId, applicationIds, emails);
      const { sent = [], skipped = [], copied = [] } = res?.data ?? {};
      const undelivered = sent.filter((x) => x.warning).length;
      const reached = copied.filter((c) => !c.warning).length;
      if (sent.length) toast.success(`Assessment sent to ${sent.length} applicant${s(sent.length)}${reached ? `, with a copy to ${reached} ${reached === 1 ? 'person' : 'people'}` : ''}`);
      // Their links work, but the email didn't reach them (a bounced address, or mail off).
      if (undelivered) toast.message(`${undelivered} email${s(undelivered)} couldn't be delivered. Check the address and resend.`);
      for (const c of copied.filter((x) => x.warning)) toast.message(`The copy to ${c.email} couldn't be delivered`);
      if (skipped.length) toast.message(`${skipped.length} skipped: ${[...new Set(skipped.map((x) => x.reason))].slice(0, 3).join('; ')}`);
      if (!sent.length && emails.length) toast.message('No copy was sent, because no applicant was sent the assessment');
      setOpen(false);
      setCopy('');
      onDone();
    } catch (err) {
      toast.error(extractApiErrorMessage(err, 'Could not send the assessment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50">
        <Send className="h-3.5 w-3.5" /> Send assessment ({n})
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={close} />
          <form onSubmit={send} role="dialog" aria-modal="true" aria-labelledby="send-assessment-title" noValidate
            className="relative z-10 max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-card p-6 shadow-xl">
            <h3 id="send-assessment-title" className="text-lg font-semibold text-slate-900">Send the assessment to {n} applicant{s(n)}?</h3>
            <p className="mt-1 text-sm text-slate-500">
              Each gets an email with the assessment for their level and a private link. Anyone who already submitted, or was removed, rejected or withdrew, is skipped.
            </p>
            <label htmlFor="send-assessment-copy" className="mt-5 block text-sm font-medium text-slate-900">Send a copy to <span className="font-normal text-slate-500">(optional)</span></label>
            <textarea id="send-assessment-copy" autoFocus rows={2} value={copy} disabled={busy} onChange={(e) => setCopy(e.target.value)}
              placeholder="name@example.com, name2@example.com" aria-invalid={!!problem} aria-describedby="send-assessment-copy-help"
              className={`mt-1.5 w-full resize-none rounded-lg border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 ${problem ? 'border-rose-400' : 'border-slate-300'}`} />
            <p id="send-assessment-copy-help" role={problem ? 'alert' : undefined} className={`mt-1 text-xs ${problem ? 'text-rose-600' : 'text-slate-500'}`}>
              {problem || 'They get one summary email listing the applicants’ names and emails. It leaves out the private links, and applicants aren’t told.'}
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" onClick={close} disabled={busy} className="rounded-xl border border-slate-200 bg-card px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={busy || !!problem} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
                {busy && <Loader2 className="h-4 w-4 animate-spin text-white" />}Send to {n}
              </button>
            </div>
          </form>
        </div>, document.body)}
    </>
  );
}
