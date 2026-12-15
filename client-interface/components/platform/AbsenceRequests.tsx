'use client';

import Link from 'next/link';
import { RelativeTime } from '@/components/platform/primitives';
import { ErrorState } from '@/components/shared/ErrorState';
import { qk, STALE, useApiQuery } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';

/**
 * Workspaces asking for the absence credits extra. Agree the price first, then
 * turn it on with the workspace's "Absence credits" feature override; that is
 * the only switch, so it is linked rather than repeated here.
 */
export function AbsenceRequests() {
  const { data, error, refetch } = useApiQuery({ queryKey: qk.platform.absenceRequests, queryFn: absenceCreditsApi.platform.waiting, staleTime: STALE.short, errorMessage: 'Could not load absence credit requests' });
  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!data?.length) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Absence credits requests</h2>
      <ul className="space-y-3">
        {data.map((r) => (
          <li key={r.organization.id} className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-border bg-card p-4">
            <div className="min-w-0">
              <p className="font-medium">{r.organization.name}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {r.status === 'confirmed' ? <>Admin confirmed <RelativeTime date={r.confirmedAt || r.requestedAt} />. Agree the price, then turn it on.</> : <>Asked <RelativeTime date={r.requestedAt} />. Their admin has not confirmed yet.</>}
              </p>
            </div>
            <Link href={`/platform/organizations/${r.organization.id}`} className="text-sm font-medium text-brand-700 hover:underline">Open workspace</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
