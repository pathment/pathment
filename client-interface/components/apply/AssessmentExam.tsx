'use client';

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Clock, Flag, LogOut } from 'lucide-react';
import { useScrollLock } from '@/lib/hooks/useScrollLock';
import { BlockOverlay, OverlayButton } from '@/components/proctoring/ProctorUI';

/**
 * The exam view of an intake assessment: one question at a time, the clock
 * always in sight, a navigator to jump between questions, and a review page
 * before submitting. The runner owns the answers; these only draw.
 */

const mmss = (secs: number) => {
  const s = Math.max(0, secs);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};

/** The clock: big, always visible, amber under five minutes, red and pulsing under one. */
export function ExamTimer({ remaining, total }: { remaining: number; total?: number | null }) {
  const low = remaining <= 60;
  const warn = !low && remaining <= 300;
  const pct = total ? Math.max(0, Math.min(100, (remaining / (total * 60)) * 100)) : null;
  return (
    <div
      role="timer"
      aria-live={low ? 'assertive' : 'off'}
      aria-label={`Time left ${mmss(remaining)}`}
      className={`relative flex items-center gap-2 overflow-hidden rounded-xl border px-3 py-1.5 sm:px-4 sm:py-2 ${
        low ? 'border-red-300 bg-red-50 text-red-700 animate-pulse dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300'
          : warn ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200'
            : 'border-slate-200 bg-card text-slate-900'}`}
    >
      <Clock className="h-5 w-5 shrink-0" />
      <div className="leading-none">
        <p className="hidden text-[10px] font-semibold uppercase tracking-wider opacity-70 sm:block">Time left</p>
        <p className="font-mono text-2xl font-bold tabular-nums sm:text-[28px]">{mmss(remaining)}</p>
      </div>
      {pct !== null && (
        <span className={`absolute inset-x-0 bottom-0 h-1 origin-left ${low ? 'bg-red-500' : warn ? 'bg-amber-500' : 'bg-brand-500'}`} style={{ transform: `scaleX(${pct / 100})` }} />
      )}
    </div>
  );
}

export interface NavItem {
  id: string;
  section: string;
  answered: boolean;
  flagged: boolean;
  missing: boolean;
}

/** Every question as a numbered square, grouped by section. */
export function QuestionNav({ items, current, onGo, disabled }: {
  items: NavItem[];
  current: number;
  onGo: (i: number) => void;
  disabled?: boolean;
}) {
  const groups: { section: string; start: number; items: NavItem[] }[] = [];
  items.forEach((it, i) => {
    const last = groups[groups.length - 1];
    if (last && last.section === it.section) last.items.push(it);
    else groups.push({ section: it.section, start: i, items: [it] });
  });
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={`${g.section}-${g.start}`}>
          {g.section && <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{g.section}</p>}
          <div className="grid grid-cols-6 gap-1.5">
            {g.items.map((it, k) => {
              const i = g.start + k;
              const here = i === current;
              return (
                <button
                  key={it.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => onGo(i)}
                  aria-label={`Question ${i + 1}${it.answered ? ', answered' : ', not answered'}${it.flagged ? ', flagged' : ''}`}
                  aria-current={here ? 'step' : undefined}
                  className={`relative grid h-9 place-items-center rounded-lg text-xs font-semibold tabular-nums transition disabled:cursor-not-allowed ${
                    it.missing ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-300 dark:bg-rose-500/15 dark:text-rose-300'
                      : it.answered ? 'bg-brand-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/10 dark:text-slate-300'} ${here ? 'ring-2 ring-offset-2 ring-brand-500 ring-offset-card' : ''}`}
                >
                  {i + 1}
                  {it.flagged && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-card" />}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded bg-brand-600" />Answered</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded bg-slate-200" />Not yet</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" />Flagged</span>
      </div>
    </div>
  );
}

/** The exam takes the whole window, above the status page. */
export function ExamShell({ children }: { children: ReactNode }) {
  useScrollLock(true);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div data-public-appearance className="fixed inset-0 z-40 flex flex-col bg-canvas">{children}</div>,
    document.body,
  );
}

/**
 * They left the page and came back: the questions stay covered until they say
 * they understand. The first time is a warning, the last one before the limit
 * says plainly that the next leave submits the assessment.
 */
export function AwayOverlay({ count, limit, onAcknowledge }: { count: number; limit: number; onAcknowledge: () => void }) {
  const left = limit - count; // leaves still allowed before it submits on the next
  const last = left <= 1;
  return (
    <BlockOverlay
      tone={last ? 'red' : 'amber'}
      icon={<LogOut className="h-8 w-8" />}
      title={last ? 'Last warning' : 'Warning: you left the assessment'}
      action={<OverlayButton onClick={onAcknowledge} icon={<Check className="h-5 w-5" />}>I understand, continue</OverlayButton>}
      footnote={(
        <div className="mt-5 flex items-center justify-center gap-1.5" aria-label={`Left ${count} of ${limit} times`}>
          {Array.from({ length: limit }, (_, i) => (
            <span key={i} className={`h-2 w-8 rounded-full ${i < count ? (last ? 'bg-red-500' : 'bg-amber-400') : 'bg-slate-200 dark:bg-white/15'}`} />
          ))}
        </div>
      )}
    >
      {last ? (
        <>
          You left the assessment again. <span className="font-semibold text-red-700 dark:text-red-300">If you leave one more time, your assessment will be submitted automatically</span> with the answers you have so far.
        </>
      ) : (
        <>
          Switching to another tab, window or app is not allowed. This was recorded. If you leave {limit} times, your assessment is submitted automatically.
        </>
      )}
    </BlockOverlay>
  );
}

/** The flag toggle under a question. */
export function FlagButton({ flagged, onToggle }: { flagged: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={flagged}
      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ${flagged ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/10'}`}>
      <Flag className={`h-3.5 w-3.5 ${flagged ? 'fill-amber-400 text-amber-500' : ''}`} />{flagged ? 'Flagged for review' : 'Flag for review'}
    </button>
  );
}

export const WarnLine = ({ children }: { children: ReactNode }) => (
  <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />{children}</p>
);
