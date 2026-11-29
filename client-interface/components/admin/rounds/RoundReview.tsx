'use client';

import { useState } from 'react';
import { ClipboardCheck, Clock } from 'lucide-react';
import { useApiQuery, useInvalidate, qk } from '@/lib/query';
import { roundApi, type ReviewQueueItem, type RoundDetail } from '@/lib/services/round-api';
import { Person } from '@/components/shared';
import { EmptyState, PanelHeader, Spinner, panel, pts } from '@/components/admin/pools/poolUi';
import { RoundReviewDrawer } from '@/components/admin/rounds/RoundReviewDrawer';

/**
 * What a round has waiting for a review, and the screen to do one.
 *
 * A round is a clan, so its work also reaches the ordinary review queue of
 * anybody who mentors it — and that is still true. It is not enough on its
 * own: the two live rounds carry no mentors at all (the migration had none to
 * copy, because an old pool had no mentor roster and admins reviewed it), so
 * that queue is empty for everybody and an admin reading "3 waiting for a
 * review" had nowhere to do one. This is the same screen the pool had, for
 * whoever holds `pool.review` — an admin or the round's own mentors.
 */
export function RoundReview({ data, onChange }: { data: RoundDetail; onChange: () => void }) {
  const { round } = data;
  const invalidate = useInvalidate();
  const [openAt, setOpenAt] = useState<number | null>(null);

  const { data: queue, loading, error } = useApiQuery({
    queryKey: ['rounds', round.id, 'review-queue'],
    queryFn: () => roundApi.reviewQueue(round.id),
    errorMessage: 'Could not load what is waiting for a review',
  });

  const items: ReviewQueueItem[] = queue || [];
  const open = openAt === null ? null : items[openAt];

  const afterDecision = () => {
    invalidate(['rounds', round.id, 'review-queue']);
    invalidate(qk.round.detail(round.id));
    onChange();
  };

  return (
    <section className={panel}>
      <PanelHeader
        icon={ClipboardCheck}
        title="To review"
        count={items.length}
        subtitle={items.length
          ? 'Oldest first. Open one to rate it — the rating is what the round score is built from.'
          : 'Nothing is waiting. Work shows up here the moment a candidate hands it in.'}
      />

      {loading && <div className="p-6"><Spinner /></div>}
      {error && <p className="px-5 py-4 text-sm text-rose-700 sm:px-6">{error}</p>}

      {!loading && !error && items.length === 0 && (
        <div className="px-5 py-6 sm:px-6">
          <EmptyState
            title="Nothing to review yet"
            text="When a candidate hands something in it waits here, and on the mentors' own review queue."
          />
        </div>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-border">
          {items.map((item, i) => (
            <li key={item.submissionId}>
              <button
                onClick={() => setOpenAt(i)}
                className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-left transition-colors hover:bg-muted/50 sm:px-6"
              >
                <Person
                  person={{ name: item.member.name, email: item.member.email, avatarUrl: item.member.avatarUrl }}
                  size="sm"
                  className="min-w-48 flex-1"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-slate-800">{item.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {item.level ? `${item.level} · ` : ''}
                    v{item.version} · handed in {new Date(item.submittedAt).toLocaleDateString()}
                  </span>
                </span>
                {item.isLate && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                    <Clock className="h-3 w-3" aria-hidden="true" /> Late
                  </span>
                )}
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  worth {pts(item.points ?? 0)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <RoundReviewDrawer
          roundId={round.id}
          item={open}
          onClose={() => setOpenAt(null)}
          onDone={afterDecision}
          // Queue mode: deciding one takes you to the next rather than closing,
          // because clearing a round one round trip at a time is the whole job.
          onReviewed={() => {
            afterDecision();
            setOpenAt((i) => (i !== null && i + 1 < items.length ? i : null));
          }}
          next={{
            onClick: () => setOpenAt((i) => Math.min((i ?? 0) + 1, items.length - 1)),
            disabled: openAt === null || openAt >= items.length - 1,
            position: `${(openAt ?? 0) + 1} of ${items.length}`,
          }}
          prev={{
            onClick: () => setOpenAt((i) => Math.max((i ?? 0) - 1, 0)),
            disabled: !openAt,
          }}
        />
      )}
    </section>
  );
}
