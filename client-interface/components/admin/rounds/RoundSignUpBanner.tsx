'use client';

import { ArrowRight, Hourglass } from 'lucide-react';
import type { RoundSignUpSummary } from '@/lib/services/round-api';
import { bannerDetail, bannerTitle, bannerTone } from '@/lib/utils/round-sign-up';

/**
 * The round says who it is still waiting on.
 *
 * People accepted through the intake are not members until they create an
 * account, so a round with 38 members and 166 accepted applicants on the way
 * looked as if those 166 had gone missing. This sits above the tabs, on every
 * one of them, until the last of them signs up.
 */
const TONE = {
  brand: {
    box: 'border-brand-200 bg-brand-50/70 dark:border-brand-500/30 dark:bg-brand-500/10',
    icon: 'bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300',
    title: 'text-brand-900 dark:text-brand-100',
  },
  amber: {
    box: 'border-amber-200 bg-amber-50/80 dark:border-amber-500/30 dark:bg-amber-500/10',
    icon: 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
    title: 'text-amber-900 dark:text-amber-100',
  },
} as const;

export function RoundSignUpBanner({ summary, onOpen }: {
  summary: RoundSignUpSummary | null | undefined;
  onOpen: () => void;
}) {
  const title = bannerTitle(summary);
  if (!title || !summary) return null;
  const tone = TONE[bannerTone(summary) === 'amber' ? 'amber' : 'brand'];

  return (
    <div role="status" className={`flex flex-wrap items-center gap-4 rounded-2xl border px-4 py-3.5 sm:px-5 ${tone.box}`}>
      <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${tone.icon}`}>
        <Hourglass className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-semibold ${tone.title}`}>{title}</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">{bannerDetail(summary)}</p>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-sm font-medium text-slate-800 shadow-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-brand-500"
      >
        See who <ArrowRight className="size-4" aria-hidden />
      </button>
    </div>
  );
}
