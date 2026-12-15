'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/shared/ErrorState';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, STALE, useApiQuery, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import { workspacePath } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Pill, primaryButton, quietButton } from './AbsenceParts';

/** The paid extra on Settings → Plans: what it is, who asked, and the admin's answer. */
export function AbsenceExtraCard({ canManage }: { canManage: boolean }) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState<string | null>(null);
  const { data: access, error, refetch } = useApiQuery({ queryKey: qk.absence.access, queryFn: absenceCreditsApi.access.status, staleTime: STALE.short, errorMessage: 'Could not load paid extras' });
  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!access) return null;

  const decide = async (confirmed: boolean) => {
    if (!await confirm(confirmed
      ? { title: 'Confirm absence credits?', description: 'This is a paid extra. Pathment contacts you about the price before turning it on. No payment is taken here.', confirmLabel: 'Confirm' }
      : { title: access.status === 'confirmed' ? 'Cancel this request?' : 'Decline this request?', description: 'Your mentors can ask again later.', confirmLabel: access.status === 'confirmed' ? 'Cancel request' : 'Decline', cancelLabel: 'Keep it' })) return;
    setBusy(confirmed ? 'yes' : 'no');
    try { await absenceCreditsApi.access.decide(confirmed); toast.success(confirmed ? 'Confirmed. Pathment will contact you.' : 'Done'); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Your answer was not saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(null); }
  };

  return (
    <section aria-label="Paid extras">
      <h3 className="mb-3 font-semibold text-foreground">Paid extras</h3>
      <article className="rounded-2xl border border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold text-foreground">Absence credits</h4>
          {access.status === 'active' ? <Pill tone="good">On</Pill>
            : access.status === 'confirmed' ? <Pill tone="warn">Waiting for Pathment</Pill>
              : access.status === 'requested' ? <Pill tone="warn">Requested</Pill> : <span className="text-sm font-medium text-muted-foreground">Contact us for the price</span>}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">Mentees get a few free absences each quarter. After that, each weekly review they miss without leave adds a fine that their mentor collects. Each clan turns it on for itself, and you set the highest fine.</p>
        {access.status === 'requested' && <p className="mt-3 text-sm text-foreground">{access.requestedBy || 'A mentor'} asked for this{access.requestedAt ? ` on ${new Date(access.requestedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : ''}.</p>}
        {access.status === 'confirmed' && <p className="mt-3 text-sm text-foreground">You confirmed it. Pathment will agree the price with you, then turn it on.</p>}
        {access.status === 'active' ? (
          <Link href={workspacePath('/admin/absence-credits')} className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">Open absence credits</Link>
        ) : canManage && (
          <div className="mt-4 flex flex-wrap gap-2">
            {access.status !== 'confirmed' && <button type="button" onClick={() => decide(true)} disabled={busy !== null} className={primaryButton}>{busy === 'yes' && <Loader2 className="h-4 w-4 animate-spin" />}{access.status === 'requested' ? 'Confirm' : 'Ask for this'}</button>}
            {access.status !== 'none' && <button type="button" onClick={() => decide(false)} disabled={busy !== null} className={quietButton}>{access.status === 'confirmed' ? 'Cancel request' : 'Decline'}</button>}
          </div>
        )}
      </article>
    </section>
  );
}
