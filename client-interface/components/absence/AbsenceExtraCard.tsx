'use client';

import Link from 'next/link';
import { ErrorState } from '@/components/shared/ErrorState';
import { qk, STALE, useApiQuery } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import { workspacePath } from '@/lib/services/workspace-scope';
import { Pill } from './AbsenceParts';

/** Settings → Plans: what absence credits are, and whether a clan uses them. Mentors turn them on. */
export function AbsenceExtraCard() {
  const { data: access, error, refetch } = useApiQuery({ queryKey: qk.absence.access, queryFn: absenceCreditsApi.access.status, staleTime: STALE.short, errorMessage: 'Could not load extras' });
  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!access) return null;

  return (
    <section aria-label="Extras">
      <h3 className="mb-3 font-semibold text-foreground">Extras</h3>
      <article className="rounded-2xl border border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold text-foreground">Absence credits</h4>
          {access.status === 'active' ? <Pill tone="good">In use</Pill> : <Pill tone="quiet">{access.status === 'off' ? 'Off' : 'Not used yet'}</Pill>}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">Mentees get a few free absences each quarter. After that, each weekly review they miss without leave adds a fine that their mentor collects. You set the highest fine.</p>
        {access.status === 'available' && <p className="mt-3 text-sm text-foreground">A mentor turns it on for their own clan with Enable credits on Clan Review.</p>}
        {access.status === 'off' && <p className="mt-3 text-sm text-foreground">Pathment turned this off for your workspace. Contact us to use it again.</p>}
        {access.status === 'active' && <Link href={workspacePath('/admin/absence-credits')} className="mt-4 inline-block text-sm font-medium text-brand-700 hover:underline">Open absence credits</Link>}
      </article>
    </section>
  );
}
