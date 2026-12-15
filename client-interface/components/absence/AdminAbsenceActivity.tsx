'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { qk, STALE } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { quietButton, RowsSkeleton } from './AbsenceParts';

/** Every change, newest first. Nothing here can be edited or removed. */
export function AdminAbsenceActivity() {
  const query = useInfiniteQuery({
    queryKey: qk.absence.activity,
    queryFn: ({ pageParam }) => absenceCreditsApi.admin.activity(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.more ? last.events[last.events.length - 1]?.createdAt : undefined),
    staleTime: STALE.short,
  });
  if (query.isPending) return <RowsSkeleton rows={6} />;
  if (query.error) return <ErrorState message={extractApiErrorMessage(query.error, 'Could not load the activity')} onRetry={() => void query.refetch()} />;
  const events = query.data.pages.flatMap((p) => p.events);
  if (!events.length) return <EmptyState title="No activity yet" description="Payments, waivers, corrections and settings changes appear here." />;
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
        {events.map((e) => (
          <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="break-words text-foreground">{e.menteeName && <span className="font-medium">{e.menteeName}: </span>}{e.text}</p>
              <p className="text-xs text-muted-foreground">{[e.clanName, e.actorName].filter(Boolean).join(' · ')}</p>
            </div>
            <time dateTime={e.createdAt} className="shrink-0 text-xs text-muted-foreground">{new Date(e.createdAt).toLocaleString()}</time>
          </li>
        ))}
      </ul>
      {query.hasNextPage && <div className="text-center"><button type="button" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage} className={quietButton}>{query.isFetchingNextPage ? 'Loading…' : 'Show older'}</button></div>}
    </div>
  );
}
