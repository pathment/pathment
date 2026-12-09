'use client';

import type { ReactNode } from 'react';
import { CalendarCheck, Check, ShieldCheck, Sparkles, Star, Users } from 'lucide-react';
import { ClanStatusBadge } from '@/components/shared/ClanStatusBadge';
import {
  audienceHint, audienceLabel, fitChips, seatsText,
  type ClanCardData, type ClanFit, type ChipTone,
} from '@/lib/clans/suggest';

/**
 * One clan, the same way on every "which clan?" screen.
 *
 * Who leads it, who it is for (girls, boys, mixed — and where that came from),
 * which levels it serves, how many mentees attend and how many are paused, how
 * full it is including the people about to land, whether its mentors hold the
 * weekly review, and — when a person is in view — how it fits them. A clan the
 * system will not suggest still renders, with the reason, so an admin can
 * choose it on purpose.
 */

const TONE: Record<ChipTone, string> = {
  good: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
  ok: 'bg-muted text-muted-foreground',
  warn: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  bad: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
};

export function Chip({ className, title, children }: { className: string; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${className}`}>
      {children}
    </span>
  );
}

/** Girls / Boys / Mixed, with where it came from in the tooltip. */
export function AudienceChip({ clan }: { clan: Pick<ClanCardData, 'audience' | 'audienceSource'> }) {
  const label = audienceLabel(clan.audience);
  const tone = clan.audience === 'female'
    ? 'bg-pink-50 text-pink-700 dark:bg-pink-950/40 dark:text-pink-300'
    : clan.audience === 'male'
      ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300'
      : 'bg-muted text-muted-foreground';
  return (
    <Chip className={`${tone} ${clan.audienceSource === 'lead' ? 'border border-dashed border-current/30' : ''}`} title={audienceHint(clan.audienceSource)}>
      {label}{clan.audienceSource === 'lead' ? '?' : ''}
    </Chip>
  );
}

/** How a clan fits one person: level, gender, country. Worst first. */
export function ClanFitChips({ fit, clan }: { fit: ClanFit | null | undefined; clan: Pick<ClanCardData, 'audience'> }) {
  const chips = fitChips(fit, clan);
  if (!chips.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {chips.map((c) => <Chip key={c.key} className={TONE[c.tone]}>{c.label}</Chip>)}
    </span>
  );
}

/** Seated (grey) and about-to-land (brand) against the clan's limit. */
export function SeatsBar({ clan, planned = 0 }: { clan: ClanCardData; planned?: number }) {
  if (!clan.cap) return null;
  const pct = (n: number) => `${Math.min(100, Math.max(0, (n / clan.cap!) * 100))}%`;
  const over = clan.seated + planned > clan.cap;
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
      <div className="flex h-full">
        <div className="bg-slate-400" style={{ width: pct(clan.seated) }} />
        <div className={over ? 'bg-rose-500' : 'bg-brand-500'} style={{ width: pct(planned) }} />
      </div>
    </div>
  );
}

/** Whether its mentors are holding the weekly review — what makes a clan worth joining. */
export function ReviewActivity({ clan }: { clan: Pick<ClanCardData, 'activity' | 'reviewWeeks' | 'lastReviewAt'> }) {
  if (!clan.activity) return null;
  const last = clan.lastReviewAt ? ago(clan.lastReviewAt) : null;
  if (clan.activity === 'none') {
    return (
      <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400" title={last ? `Last review ${last}` : 'No review on record'}>
        <CalendarCheck className="h-3 w-3" aria-hidden />No reviews in 4 weeks{last ? ` · last ${last}` : ''}
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center gap-1 ${clan.activity === 'regular' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
      <CalendarCheck className="h-3 w-3" aria-hidden />Reviews {clan.reviewWeeks ?? 0} of last 4 weeks{last ? ` · ${last}` : ''}
    </span>
  );
}

export function ago(iso: string) {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return `${Math.round(days / 7)} weeks ago`;
}

export function ClanCard({
  clan,
  planned = 0,
  fit,
  suggested = false,
  preferred = false,
  preferredLabel = 'Their preference',
  selected = false,
  onSelect,
  disabledReason = null,
  note = null,
  showProgram = false,
  badges,
  footer,
}: {
  clan: ClanCardData;
  /** People about to land here in this run. */
  planned?: number;
  /** How it fits the person in view. */
  fit?: ClanFit | null;
  suggested?: boolean;
  preferred?: boolean;
  preferredLabel?: string;
  selected?: boolean;
  /** Makes the card a radio option. */
  onSelect?: () => void;
  /** Why it cannot be chosen here at all. */
  disabledReason?: string | null;
  /** Why the system will not suggest it (it can still be chosen). */
  note?: string | null;
  showProgram?: boolean;
  badges?: ReactNode;
  footer?: ReactNode;
}) {
  const levels = clan.levels?.length ? clan.levels.join(', ') : 'Any level';
  const warning = disabledReason || clan.problem || note;
  const body = (
    <>
      {onSelect && (
        <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300'}`}>
          {selected && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
        </span>
      )}
      <span className="min-w-0 flex-1 space-y-1.5">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{clan.name}</span>
          {suggested && (
            <Chip className="bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Sparkles className="h-3 w-3" aria-hidden />Suggested</Chip>
          )}
          {preferred && <Chip className="bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"><Star className="h-3 w-3" aria-hidden />{preferredLabel}</Chip>}
          <AudienceChip clan={clan} />
          {clan.kind === 'standing' && <Chip className="bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">Standing</Chip>}
          <ClanStatusBadge status={clan.status} />
          {badges}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {showProgram && clan.programName && <span className="truncate">{clan.programName}</span>}
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3 w-3" aria-hidden />{clan.lead?.name ? clan.lead.name : 'No lead mentor'}
          </span>
          <span>{levels}</span>
        </span>
        <SeatsBar clan={clan} planned={planned} />
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Users className="h-3 w-3" aria-hidden />{clan.active} attending{clan.paused ? ` · ${clan.paused} paused` : ''}
          </span>
          <span>{seatsText(clan, planned)}{planned ? ` (+${planned} now)` : ''}</span>
          <ReviewActivity clan={clan} />
        </span>
        {fit && <ClanFitChips fit={fit} clan={clan} />}
        {warning && <span className="block text-xs font-medium text-amber-700 dark:text-amber-300">{warning}</span>}
        {footer}
      </span>
    </>
  );

  const frame = `flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
    selected ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500/30 dark:bg-brand-950/20' : 'border-border bg-card'
  }`;
  if (!onSelect) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={!!disabledReason}
      onClick={onSelect}
      className={`${frame} focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
        disabledReason ? 'cursor-not-allowed opacity-60' : selected ? '' : 'hover:border-brand-300 hover:bg-muted/40'
      }`}
    >
      {body}
    </button>
  );
}

export default ClanCard;
