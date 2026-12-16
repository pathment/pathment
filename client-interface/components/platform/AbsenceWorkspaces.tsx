'use client';

import Link from 'next/link';
import { RelativeTime } from '@/components/platform/primitives';
import { ErrorState } from '@/components/shared/ErrorState';
import { qk, STALE, useApiQuery } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';

/**
 * Workspaces using absence credits. Mentors turn it on themselves, so this list
 * is how an operator finds out. Setting the workspace's "Absence credits"
 * feature override to off takes it away.
 */
export function AbsenceWorkspaces() {
  const { data, error, refetch } = useApiQuery({ queryKey: qk.platform.absenceWorkspaces, queryFn: absenceCreditsApi.platform.workspaces, staleTime: STALE.short, errorMessage: 'Could not load workspaces using absence credits' });
  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!data?.length) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-3 font-semibold">Using absence credits</h2>
      <ul className="space-y-3">
        {data.map((w) => (
          <li key={w.organization.id} className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-border bg-card p-4">
            <div className="min-w-0">
              <p className="font-medium">{w.organization.name}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Turned on by {w.startedBy || 'an operator'} <RelativeTime date={w.startedAt} /></p>
            </div>
            <Link href={`/platform/organizations/${w.organization.id}`} className="text-sm font-medium text-brand-700 hover:underline">Open workspace</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
