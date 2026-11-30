'use client';

import { useEffect, useRef } from 'react';
import { Avatar } from '@/components/shared/Avatar';
import { getInitials } from '@/lib/utils/formatting';
import type { RoundCandidate } from '@/lib/services/round-api';

/**
 * One face in the round's row, deliberately the clan review face.
 *
 * Same shape, same ring, same marker under the one you are looking at,
 * because stepping through a round and stepping through a clan review are the
 * same motion and an admin should not have to learn it twice. What the ring
 * MEANS is the one difference: a clan review ring is today's plan, and a
 * round has no day — so here it is how much of their work has been approved.
 *
 *   the ring   approved out of what they hold, dashed when they hold nothing
 *   the dot    work waiting for a review, with a count
 */

function WorkRing({ work }: { work: RoundCandidate['work'] }) {
  const R = 31.5;
  const C = 2 * Math.PI * R;
  const none = work.assigned === 0;
  const share = work.assigned > 0 ? work.scored / work.assigned : 0;
  const complete = work.assigned > 0 && work.scored === work.assigned;
  return (
    <svg viewBox="0 0 68 68" className="absolute inset-0 h-full w-full -rotate-90" aria-hidden>
      <circle
        cx="34" cy="34" r={R} fill="none" strokeWidth="3.5"
        className={none ? 'stroke-slate-300 dark:stroke-slate-600' : 'stroke-slate-200 dark:stroke-slate-700'}
        strokeDasharray={none ? '3 4' : undefined}
      />
      {!none && share > 0 && (
        <circle
          cx="34" cy="34" r={R} fill="none" strokeWidth="3.5" strokeLinecap="round"
          className={`transition-[stroke-dashoffset] duration-500 ease-out ${complete ? 'stroke-emerald-500' : 'stroke-brand-500'}`}
          strokeDasharray={C} strokeDashoffset={C * (1 - share)}
        />
      )}
    </svg>
  );
}

const title = (c: RoundCandidate) => {
  const bits = [c.name || c.email];
  if (c.level) bits.push(c.level);
  bits.push(c.work.assigned
    ? `${c.work.scored} of ${c.work.assigned} approved`
    : 'nothing given to them yet');
  if (c.work.awaitingReview) bits.push(`${c.work.awaitingReview} waiting for a review`);
  return bits.join(' · ');
};

export function RoundFace({ candidate, isActive, onClick, waitingOnTime }: {
  candidate: RoundCandidate;
  isActive: boolean;
  onClick: () => void;
  /** They have asked for more time and nobody has answered. */
  waitingOnTime?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [isActive]);

  const name = candidate.name || candidate.email;
  const firstName = name.split(' ')[0];

  return (
    <button
      ref={ref}
      onClick={onClick}
      title={title(candidate)}
      aria-pressed={isActive}
      className={`group/card relative flex shrink-0 snap-start flex-col items-center gap-2 rounded-2xl px-1.5 pb-1.5 pt-2 outline-none transition-colors ${
        isActive ? 'w-[92px] bg-brand-50/80 dark:bg-brand-500/10' : 'w-[84px]'
      }`}
    >
      {isActive && (
        <span
          aria-hidden
          className="absolute -bottom-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 rounded-[2px] bg-brand-500"
        />
      )}
      <div className="relative">
        <div className={`relative rounded-full p-[5px] transition-transform duration-200 group-hover/card:-translate-y-0.5 ${
          isActive ? 'scale-110 drop-shadow-[0_6px_12px_rgba(16,185,129,0.25)]' : ''}`}
        >
          <WorkRing work={candidate.work} />
          <div className="relative rounded-full bg-card p-[1px]">
            <Avatar name={name} src={candidate.avatarUrl} initials={getInitials(name)} size="lg" />
          </div>
        </div>

        {/* The mentor's move, as on clan review. */}
        {!!candidate.work.awaitingReview && (
          <span
            className="absolute -right-1 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-card bg-brand-600 px-1 text-[10px] font-bold tabular-nums text-white"
            aria-label={`${candidate.work.awaitingReview} waiting for a review`}
          >
            {candidate.work.awaitingReview}
          </span>
        )}

        {/* Asking for more time: the other thing waiting on a person. */}
        {waitingOnTime && (
          <span
            className="absolute -bottom-0.5 -right-0.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-card bg-amber-500 text-[10px] font-bold text-white"
            aria-label="Waiting on an answer about more time"
          >
            ?
          </span>
        )}
      </div>

      <span className={`max-w-full truncate text-xs ${
        isActive
          ? 'rounded-full bg-brand-600 px-2 py-0.5 font-semibold text-white'
          : 'font-medium text-slate-700 group-hover/card:text-slate-900'
      }`}
      >
        {firstName}
      </span>
      {candidate.level && (
        <span className="max-w-full truncate text-[10px] text-muted-foreground">{candidate.level}</span>
      )}
    </button>
  );
}
