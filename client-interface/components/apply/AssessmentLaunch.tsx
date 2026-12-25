'use client';

import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight, CalendarClock, Check, ClipboardList, Eye, Keyboard, Laptop, ListChecks, Loader2, Mic, Play, RotateCcw, Timer, Video, X,
} from 'lucide-react';
import { useScrollLock } from '@/lib/hooks/useScrollLock';
import type { InstructionStep, LaunchFacts } from '@/lib/assessments/launch';

export { buildInstructionSteps, sectionsOf, type LaunchFacts } from '@/lib/assessments/launch';

/**
 * The pieces of starting an intake assessment, before the clock runs: the
 * "your assessment is ready" card on the status page, and the full-screen,
 * step-by-step launch (instructions, system check, screen share, begin) it
 * opens. The runner owns the state and the devices; these only draw.
 */

const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

// ── The card on the status page ──────────────────────────────────────────────

function Fact({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-card px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">{icon}{label}</div>
      <p className="mt-1 text-sm font-semibold text-slate-900">{value}</p>
    </div>
  );
}

/** What the assessment asks of them, at a glance. */
export function LaunchFactGrid({ facts }: { facts: LaunchFacts }) {
  const recorded = facts.hasVideo ? 'Written and video' : facts.hasAudio ? 'Written and spoken' : 'Written';
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
      {facts.minutes ? <Fact icon={<Timer className="h-3.5 w-3.5" />} label="Time" value={`${facts.minutes} minutes`} /> : null}
      <Fact icon={<ListChecks className="h-3.5 w-3.5" />} label="Questions"
        value={`${facts.questionCount}${facts.sections.length > 1 ? ` in ${facts.sections.length} parts` : ''}`} />
      <Fact icon={<Eye className="h-3.5 w-3.5" />} label="Proctoring" value={facts.proctored ? 'Camera and screen' : 'None'} />
      <Fact icon={facts.hasVideo ? <Video className="h-3.5 w-3.5" /> : facts.hasAudio ? <Mic className="h-3.5 w-3.5" /> : <Keyboard className="h-3.5 w-3.5" />}
        label="Answers" value={recorded} />
    </div>
  );
}

export function AssessmentReadyCard({ facts, resuming, blocker, onStart }: {
  facts: LaunchFacts;
  /** They started already: the clock is running. */
  resuming: boolean;
  /** Shown instead of the button when this device can't take it. */
  blocker?: ReactNode;
  onStart: () => void;
}) {
  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-brand-200 bg-card shadow-sm dark:border-brand-500/30">
      <div className="bg-gradient-to-br from-brand-600 to-brand-700 px-6 py-6 text-white">
        <p className="text-xs font-semibold uppercase tracking-wider text-brand-100">{resuming ? 'In progress' : 'Your next step'}</p>
        <h2 className="mt-1 text-xl font-semibold">{resuming ? 'Continue your assessment' : 'Your assessment is ready'}</h2>
        <p className="mt-1 text-sm text-brand-50/90">{facts.title}</p>
        {resuming && facts.timed && (
          <p className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-medium">
            <Timer className="h-3.5 w-3.5" />Your clock is running. Go back in now.
          </p>
        )}
      </div>

      <div className="p-6">
        {facts.description && <p className="text-sm text-slate-600 whitespace-pre-wrap">{facts.description}</p>}
        <div className={facts.description ? 'mt-4' : ''}><LaunchFactGrid facts={facts} /></div>

        {facts.dueAt && !(facts.timed && resuming) && (
          <p className="mt-4 inline-flex items-center gap-1.5 text-sm text-slate-600">
            <CalendarClock className="h-4 w-4 text-brand-600" />{facts.timed ? 'Start it by ' : 'Complete it by '}<span className="font-medium text-slate-800">{fmtDate(facts.dueAt)}</span>
          </p>
        )}

        {(facts.proctored || facts.hasVideo || facts.hasAudio) && !resuming && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl bg-slate-50 p-3.5 text-sm text-slate-600 dark:bg-white/5">
            <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
            <span>
              Use a laptop or desktop computer with Chrome or Edge
              {facts.proctored ? ', your camera and microphone if you have them, and only one screen connected' : ''}. Find a quiet place
              {facts.minutes ? ` where you can stay for ${facts.minutes} minutes` : ''}.
            </span>
          </div>
        )}

        {blocker ? <div className="mt-5">{blocker}</div> : (
          <div className="mt-6 flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-4">
            <button type="button" onClick={onStart}
              className="inline-flex h-12 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-brand-600 px-7 text-base font-semibold text-white shadow-sm hover:bg-brand-700">
              <Play className="h-4 w-4" />{resuming ? 'Continue assessment' : 'Start assessment'}
            </button>
            <p className="text-xs text-slate-500">
              {resuming ? 'Your saved answers are waiting for you.'
                : facts.timed ? 'You read the instructions and check your setup first. The clock starts only when you press Begin.'
                  : 'You read the instructions first. Your answers save as you go.'}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

export function InstructionList({ steps }: { steps: InstructionStep[] }) {
  return (
    <ol className="space-y-4">
      {steps.map((s, i) => (
        <li key={s.title} className="flex gap-4">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700 ring-1 ring-brand-100 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/30">{i + 1}</span>
          <div className="min-w-0 pt-1">
            <p className="font-semibold text-slate-900">{s.title}</p>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-600">{s.body}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The one thing a shared preview adds to the applicant's screens. */
export function PreviewBar({ onRestart }: { onRestart: () => void }) {
  return (
    <div className="shrink-0 border-b border-amber-200 bg-amber-50 text-amber-900">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-1.5 text-xs">
        <Eye className="h-3.5 w-3.5 shrink-0" />
        <p className="min-w-0 flex-1"><span className="font-semibold">Preview.</span> This is what applicants see. Your answers are not saved or submitted.</p>
        <button type="button" onClick={onRestart} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium hover:bg-amber-100">
          <RotateCcw className="h-3.5 w-3.5" />Start again
        </button>
      </div>
    </div>
  );
}

// ── The full-screen launch ───────────────────────────────────────────────────

export type LaunchStep = 'rules' | 'check' | 'screen';
const STEP_LABEL: Record<LaunchStep, string> = { rules: 'Instructions', check: 'System check', screen: 'Share screen' };

export function LaunchShell({ title, steps, current, onExit, children, footer, banner }: {
  title: string;
  steps: LaunchStep[];
  current: LaunchStep;
  onExit: () => void;
  children: ReactNode;
  footer: ReactNode;
  /** Above everything: the preview bar. */
  banner?: ReactNode;
}) {
  useScrollLock(true);
  const at = steps.indexOf(current);
  // Only ever opened by a click, so there is always a document here.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div data-public-appearance className="fixed inset-0 z-[60] flex flex-col bg-canvas" role="dialog" aria-modal="true" aria-label={title}>
      {banner}
      <header className="border-b border-slate-200 bg-card">
        <div className="mx-auto flex h-16 max-w-3xl items-center gap-3 px-4">
          <ClipboardList className="h-5 w-5 shrink-0 text-brand-600" />
          <p className="min-w-0 flex-1 truncate font-semibold text-slate-900">{title}</p>
          <button type="button" onClick={onExit} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800">
            <X className="h-4 w-4" />Exit
          </button>
        </div>
        <ol className="mx-auto flex max-w-3xl items-center gap-2 px-4 pb-3">
          {steps.map((s, i) => (
            <li key={s} className="flex flex-1 items-center gap-2">
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${i < at ? 'bg-emerald-500 text-white' : i === at ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
                {i < at ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={`truncate text-xs ${i === at ? 'font-semibold text-slate-900' : 'text-slate-500'}`}>{STEP_LABEL[s]}</span>
              {i < steps.length - 1 && <span className={`h-px flex-1 ${i < at ? 'bg-emerald-400' : 'bg-slate-200'}`} />}
            </li>
          ))}
        </ol>
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-8">{children}</div>
      </div>
      <footer className="border-t border-slate-200 bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">{footer}</div>
      </footer>
    </div>,
    document.body,
  );
}

/** One line of the system check: a device or a condition, its state, and what to do. */
export function CheckRow({ icon, label, state, detail, children }: {
  icon: ReactNode;
  label: string;
  /** `settled`: not perfect, but decided and fine to go on with. */
  state: 'checking' | 'ok' | 'settled' | 'problem' | 'warn' | 'idle';
  /** The state in words, after the label. */
  detail?: string;
  children?: ReactNode;
}) {
  const tone = state === 'ok' ? 'text-emerald-700' : state === 'problem' ? 'text-rose-700' : state === 'warn' ? 'text-amber-700' : state === 'settled' ? 'text-slate-600' : 'text-slate-500';
  const ring = state === 'ok' ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-500/30 dark:bg-emerald-500/5'
    : state === 'problem' ? 'border-rose-200 bg-rose-50/50 dark:border-rose-500/30 dark:bg-rose-500/5'
      : state === 'warn' ? 'border-amber-200 bg-amber-50/50 dark:border-amber-500/30 dark:bg-amber-500/5'
        : 'border-slate-200 bg-card';
  return (
    <div className={`rounded-xl border p-4 ${ring}`}>
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 shrink-0 ${tone}`}>{icon}</span>
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium text-slate-900">
            {label}
            {detail && <span className={`ml-1.5 font-normal ${tone}`}>{detail}</span>}
          </p>
          {children}
        </div>
        {(state === 'ok' || state === 'settled') && <Check className={`h-5 w-5 shrink-0 ${state === 'ok' ? 'text-emerald-600' : 'text-slate-400'}`} />}
        {state === 'checking' && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-600" />}
      </div>
    </div>
  );
}

/** What to do about a device: always a real button, never a line of small print. */
export function CheckActions({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap gap-2">{children}</div>;
}
export function CheckAction({ onClick, disabled, icon, children }: { onClick: () => void; disabled?: boolean; icon?: ReactNode; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-300 bg-card px-3.5 py-2 text-left text-sm font-medium text-slate-800 hover:border-brand-400 hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50">
      {icon}{children}
    </button>
  );
}

export const NextButton = ({ onClick, disabled, children, busy }: { onClick: () => void; disabled?: boolean; children: ReactNode; busy?: boolean }) => (
  <button type="button" onClick={onClick} disabled={disabled || busy}
    className="inline-flex h-11 items-center gap-2 rounded-xl bg-brand-600 px-6 font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
    {children}<ArrowRight className="h-4 w-4" />
  </button>
);
