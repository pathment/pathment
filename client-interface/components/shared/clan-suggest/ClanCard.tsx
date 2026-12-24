'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, CalendarCheck, Check, ShieldCheck, Sparkles, Star } from 'lucide-react';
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
  multiple = false,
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
  /** One of several that can be ticked, rather than a radio option. */
  multiple?: boolean;
  /** Why it cannot be chosen here at all. */
  disabledReason?: string | null;
  /** Why the system will not suggest it (it can still be chosen). */
  note?: string | null;
  showProgram?: boolean;
  badges?: ReactNode;
  footer?: ReactNode;
}) {
  const levels = clan.levels?.length
    ? clan.levels.map((l) => l.charAt(0).toUpperCase() + l.slice(1)).join(', ')
    : 'Any level';
  const warning = disabledReason || clan.problem || note;
  const initials = clan.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const seated = (clan.seated || 0) + planned;
  const reviewTone = clan.activity === 'regular' ? 'text-emerald-700 dark:text-emerald-400'
    : clan.activity === 'irregular' ? 'text-amber-700 dark:text-amber-300'
      : clan.activity === 'none' ? 'text-rose-600 dark:text-rose-400' : 'text-foreground';
  const tile = (label: string, value: ReactNode, sub?: ReactNode, tone = 'text-foreground', title?: string) => (
    <span className="min-w-0 rounded-lg bg-muted/50 px-2 py-1.5" title={title}>
      <span className="block truncate text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className={`block truncate text-sm font-semibold tabular-nums ${tone}`}>
        {value}{sub ? <span className="ml-1 text-[11px] font-normal text-muted-foreground">{sub}</span> : null}
      </span>
    </span>
  );
  const body = (
    <span className="block min-w-0 flex-1">
      {/* Who it is: a mark, the name, who leads it and for which level. */}
      <span className="flex items-start gap-3">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 bg-cover bg-center text-sm font-semibold text-white shadow-sm"
          style={clan.avatarUrl ? { backgroundImage: `url(${clan.avatarUrl})` } : undefined}
          aria-hidden
        >
          {clan.avatarUrl ? null : initials}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">{clan.name}</span>
            {suggested && (
              <Chip className="bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300"><Sparkles className="h-3 w-3" aria-hidden />Suggested</Chip>
            )}
            {preferred && <Chip className="bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"><Star className="h-3 w-3" aria-hidden />{preferredLabel}</Chip>}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">{clan.lead?.name ? clan.lead.name : <span className="text-amber-700 dark:text-amber-300">No lead mentor</span>} · {levels}</span>
          </span>
          {showProgram && clan.programName && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{clan.programName}</span>}
        </span>
        {onSelect && (
          <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border-2 transition-colors ${multiple ? 'rounded-md' : 'rounded-full'} ${selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 dark:border-slate-600'}`}>
            {selected && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
          </span>
        )}
      </span>

      {/* What kind of clan. */}
      <span className="mt-2.5 flex flex-wrap items-center gap-1">
        <AudienceChip clan={clan} />
        {clan.kind === 'standing' && <Chip className="bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300">Standing</Chip>}
        <ClanStatusBadge status={clan.status} />
        {badges}
      </span>

      {/* How it is doing, at a glance. */}
      <span className="mt-3 grid grid-cols-3 gap-1.5">
        {tile('Attending', clan.active, clan.paused ? `+${clan.paused} paused` : undefined)}
        {tile('Seats', clan.cap ? `${seated}/${clan.cap}` : seated, planned ? `+${planned}` : clan.cap ? undefined : 'no limit',
          clan.cap && seated > clan.cap ? 'text-rose-600 dark:text-rose-400' : 'text-foreground')}
        {tile('Reviews', clan.activity ? `${clan.reviewWeeks ?? 0}/4` : '—', clan.activity ? 'wks' : undefined, reviewTone,
          clan.lastReviewAt ? `Last review ${ago(clan.lastReviewAt)}` : undefined)}
      </span>
      {clan.cap ? (
        <span className="mt-2 block">
          <SeatsBar clan={clan} planned={planned} />
          <span className="mt-1 block text-[11px] tabular-nums text-muted-foreground">{seatsText(clan, planned)}{planned ? ` (+${planned} now)` : ''}</span>
        </span>
      ) : null}

      {fit && <span className="mt-2 block"><ClanFitChips fit={fit} clan={clan} /></span>}
      {warning && (
        <span className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />{warning}
        </span>
      )}
      {footer && <span className="mt-2 block">{footer}</span>}
    </span>
  );

  const frame = `flex h-full w-full items-start rounded-2xl border p-3.5 text-left transition-all ${
    selected ? 'border-brand-500 bg-brand-50/60 shadow-sm ring-1 ring-brand-500/30 dark:bg-brand-950/20' : 'border-border bg-card'
  }`;
  if (!onSelect) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={selected}
      disabled={!!disabledReason}
      onClick={onSelect}
      className={`${frame} focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
        disabledReason ? 'cursor-not-allowed opacity-60' : selected ? '' : 'hover:-translate-y-px hover:border-brand-300 hover:shadow-md'
      }`}
    >
      {body}
    </button>
  );
}

export default ClanCard;
