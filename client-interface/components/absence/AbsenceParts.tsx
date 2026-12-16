'use client';

import { Skeleton } from '@/components/ui/skeleton';
import type { AbsenceCharge, AbsenceLeave } from '@/lib/types/absence-credits';

const TONES = {
  good: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300',
  warn: 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300',
  bad: 'bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300',
  quiet: 'bg-muted text-muted-foreground',
} as const;
export type PillTone = keyof typeof TONES;

export function Pill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>;
}

/** What became of one absence (or refund), in the words used on all three screens. */
export function ChargeStatus({ charge, sent = false }: { charge: AbsenceCharge; sent?: boolean }) {
  if (sent && charge.status === 'open') return <Pill tone="warn">Payment sent</Pill>;
  if (charge.kind === 'refund') {
    return charge.status === 'settled' ? <Pill tone="quiet">Given back</Pill> : <Pill tone="warn">To give back</Pill>;
  }
  if (!charge.active) return <Pill tone="quiet">Excused later</Pill>;
  if (charge.status === 'covered') return <Pill tone="good">Free credit</Pill>;
  if (charge.status === 'settled') return <Pill tone="quiet">Paid</Pill>;
  if (charge.status === 'waived') return <Pill tone="quiet">Waived</Pill>;
  return <Pill tone="bad">Unpaid</Pill>;
}

export function LeaveStatus({ status }: { status: AbsenceLeave['status'] }) {
  if (status === 'approved') return <Pill tone="good">Approved</Pill>;
  if (status === 'declined') return <Pill tone="bad">Declined</Pill>;
  if (status === 'cancelled') return <Pill tone="quiet">Withdrawn</Pill>;
  return <Pill tone="warn">Waiting</Pill>;
}

export const fieldClass = 'w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-60';
export const primaryButton = 'inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50';
export const quietButton = 'inline-flex items-center justify-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50';

export function RowsSkeleton({ rows = 4 }: { rows?: number }) {
  return <div className="space-y-3" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-14 w-full rounded-2xl" />)}</div>;
}
