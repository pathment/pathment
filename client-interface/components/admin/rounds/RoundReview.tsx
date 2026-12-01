'use client';

import { useState } from 'react';
import { ChevronRight, ClipboardCheck, Clock } from 'lucide-react';
import { qk, useApiQuery, useInvalidate } from '@/lib/query';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import type { ApprovalItem } from '@/lib/hooks/mentor';
import { ReviewDrawer } from '@/components/mentor/ReviewDrawer';
import { Avatar } from '@/components/shared/Avatar';
import { EmptyState, PanelHeader, Spinner, panel, pts } from '@/components/admin/pools/poolUi';

/**
 * What a round has waiting for a review.
 *
 * Deliberately the mentor's own review screen: the same row, the same
 * `ReviewDrawer`, the same keyboard flow, because reviewing a candidate's
 * work and reviewing a mentee's work are the same job and an admin should not
 * have to learn it twice. The server answers in the mentor approvals shape
 * through the same row builder, so there is nothing here to drift.
 *
 * It exists at all because the clan path needs mentors and both live rounds
 * have none: the migration had none to copy, since an old pool had no mentor
 * roster and admins reviewed it directly. This is the admin's way in, behind
 * `pool.review`, which the admin role holds.
 */

function waitedDays(iso: string): number {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 0;
  return Math.floor((Date.now() - then) / 86400000);
}

export function RoundReview({ data, onChange }: { data: RoundDetail; onChange: () => void }) {
  const { round } = data;
  const invalidate = useInvalidate();
  const [openAt, setOpenAt] = useState<number | null>(null);

  const { data: queue, loading, error } = useApiQuery({
    queryKey: ['rounds', round.id, 'review-queue'],
    queryFn: () => roundApi.reviewQueue(round.id),
    errorMessage: 'Could not load what is waiting for a review',
  });

  const items: (ApprovalItem & { level?: string | null })[] = queue || [];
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
          ? 'Oldest first, the same screen as a clan review. The rating is what the round score is built from.'
          : 'Nothing is waiting. Work shows up here the moment a candidate hands it in.'}
      />

      {loading && <div className="p-6"><Spinner /></div>}
      {error && <p className="px-5 py-4 text-sm text-rose-700 sm:px-6">{error}</p>}

      {!loading && !error && items.length === 0 && (
        <div className="px-5 py-6 sm:px-6">
          <EmptyState
            title="Nothing to review yet"
            text="When a candidate hands something in it waits here, and in the review queue of anybody who mentors this round."
          />
        </div>
      )}

      {items.length > 0 && (
        <ul className="divide-y divide-border">
          {items.map((item, i) => {
            const waited = waitedDays(item.submittedAt);
            return (
              <li key={item.submissionId} className="flex items-center gap-4 px-5 py-4 sm:px-6">
                <Avatar
                  name={item.mentee?.name}
                  src={item.mentee?.profilePictureUrl}
                  initials={item.mentee?.avatar}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{item.title}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{item.mentee?.name}</span>
                    {item.level && (<><span className="text-slate-300">·</span><span>{item.level}</span></>)}
                    <span className="text-slate-300">·</span>
                    <span className={waited >= 3 ? 'font-medium text-amber-700' : ''}>
                      {waited === 0 ? 'today' : `waiting ${waited} day${waited === 1 ? '' : 's'}`}
                    </span>
                    {item.isLate && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-1.5 py-0.5 text-rose-700">
                        <Clock className="h-3 w-3" aria-hidden="true" /> late
                      </span>
                    )}
                    <span className="text-slate-300">·</span>
                    <span className="tabular-nums">worth {pts(item.maxPoints ?? 0)}</span>
                  </div>
                </div>
                <button
                  onClick={() => setOpenAt(i)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm text-slate-700 hover:border-brand-300 hover:text-brand-700"
                >
                  Review <ChevronRight className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {open && (
        <ReviewDrawer
          item={open}
          showMentee
          profileHref={(id) => `/admin/mentees/${id}`}
          onClose={() => setOpenAt(null)}
          onReviewed={() => {
            afterDecision();
            // The next one takes the screen, the way the mentor queue works.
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
