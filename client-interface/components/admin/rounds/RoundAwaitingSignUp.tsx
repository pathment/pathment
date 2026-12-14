'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, Hourglass, Loader2, Search, Send } from 'lucide-react';
import { Person } from '@/components/shared';
import { qk, useApiQuery } from '@/lib/query';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { roundApi, type RoundAwaitingPerson, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { countdownLabel, countdownTone, needsResend, type SignUpTone } from '@/lib/utils/round-sign-up';
import { EmptyState, ErrorNote, PanelHeader, Spinner, field, fmtDate, panel, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Everyone this round is waiting on: accepted through its intake, sent an
 * invitation, and not signed up yet.
 *
 * They are not members and cannot be: a membership needs an account. The
 * moment one of them creates theirs they join the round on their own, at the
 * level on their application. So this screen places nobody. It shows who is
 * coming, how long each invitation has left, and sends it again to anyone
 * whose link has lapsed or who seems to have lost it.
 */

const CHIP: Record<SignUpTone, string> = {
  brand: 'border-brand-200 bg-brand-50 text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-300',
  amber: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300',
  red: 'border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300',
  muted: 'border-border bg-muted text-muted-foreground',
};

type Filter = 'all' | 'attention';

export function RoundAwaitingSignUp({ data, canInvite, onChange }: {
  data: RoundDetail;
  canInvite: boolean;
  onChange: () => void;
}) {
  const roundId = data.round.id;
  const confirm = useConfirm();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sending, setSending] = useState<string | 'all' | null>(null);

  const { data: waiting, loading, error, refetch } = useApiQuery({
    queryKey: qk.round.awaitingSignUp(roundId),
    queryFn: () => roundApi.awaitingSignUp(roundId),
    errorMessage: 'Could not load who is waiting to sign up',
  });

  const people = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (waiting?.people || []).filter((p) => {
      if (filter === 'attention' && !(needsResend(p.invitation.state) || p.invitation.state === 'expiring_soon')) return false;
      if (!q) return true;
      return `${p.firstName} ${p.lastName} ${p.email}`.toLowerCase().includes(q);
    });
  }, [waiting, query, filter]);

  const closed = data.round.status === 'archived' || Boolean(data.round.frozenAt);
  const mayResend = canInvite && !closed;

  const resend = async (person: RoundAwaitingPerson | null) => {
    const everyone = waiting?.people.length || 0;
    const ok = await confirm({
      title: person ? 'Send the invitation again?' : `Send the invitation again to all ${everyone}?`,
      description: person
        ? `${person.firstName || person.email} gets a new link by email. The old one stops working.`
        : `Each of them gets a new link by email, and their old links stop working. This sends ${everyone} email${everyone === 1 ? '' : 's'}.`,
      confirmLabel: person ? 'Send again' : `Send ${everyone} invitations`,
    });
    if (!ok) return;
    setSending(person ? person.applicationId : 'all');
    try {
      const out = await roundApi.resendSignUp(roundId, person ? [person.applicationId] : undefined);
      if (out.failed.length) {
        toast.error(`${out.sent} sent, ${out.failed.length} could not be sent. ${out.failed[0].reason}`);
      } else {
        toast.success(out.sent === 1 ? 'Invitation sent again.' : `${out.sent} invitations sent again.`);
      }
      await refetch();
      onChange();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not send the invitation again'));
    } finally {
      setSending(null);
    }
  };

  if (loading && !waiting) return <Spinner />;
  if (error || !waiting) return <ErrorNote>{error || 'Could not load who is waiting to sign up'}</ErrorNote>;

  const { summary, intake } = waiting;
  const attention = summary.needsResend + summary.expiringSoon;

  return (
    <section className={panel}>
      <PanelHeader
        icon={Hourglass}
        title="Waiting to sign up"
        count={summary.total}
        subtitle={
          intake
            ? <>Accepted through <span className="font-medium text-slate-700 dark:text-slate-200">{intake.name}</span> and invited by email. Each joins this round as soon as they create their account.</>
            : 'Accepted and invited by email. Each joins this round as soon as they create their account.'
        }
        actions={mayResend && summary.total > 0 ? (
          <button type="button" className={secondaryBtn} onClick={() => void resend(null)} disabled={sending !== null}>
            {sending === 'all' ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            Send all again
          </button>
        ) : undefined}
      />

      {summary.total > 0 && (
        <div className="grid grid-cols-2 gap-px border-y border-border bg-border sm:grid-cols-4">
          <Stat label="Waiting" value={summary.total} />
          <Stat label="Invitation live" value={summary.pending} />
          <Stat label="Expiring within 3 days" value={summary.expiringSoon} tone={summary.expiringSoon ? 'amber' : undefined} />
          <Stat label="Expired, send again" value={summary.needsResend} tone={summary.needsResend ? 'red' : undefined} />
        </div>
      )}

      {summary.total === 0 ? (
        <div className="p-6">
          <EmptyState title="Everyone accepted has signed up" text="Nobody accepted through the intake is still waiting on an account." mood="happy" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 px-5 py-3 sm:px-6">
            <label className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name or email"
                aria-label="Search people waiting to sign up"
                className={`${field} pl-9`}
              />
            </label>
            <div role="tablist" aria-label="Show" className="inline-flex rounded-xl border border-border bg-muted/60 p-0.5 text-sm">
              {([['all', `Everyone (${summary.total})`], ['attention', `Needs attention (${attention})`]] as const).map(([key, text]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${filter === key ? 'bg-card text-slate-900 shadow-xs dark:text-slate-100' : 'text-muted-foreground hover:text-slate-700'}`}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          <ul className="divide-y divide-border border-t border-border">
            {people.map((p) => {
              const tone = countdownTone(p.invitation.state);
              return (
                <li key={p.applicationId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 sm:px-6">
                  <Person
                    person={{ firstName: p.firstName, lastName: p.lastName, email: p.email }}
                    fallback={p.email}
                    tertiary={p.level ? `Level: ${p.level}` : 'No level on the application'}
                    className="min-w-0 flex-1"
                  />
                  <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${CHIP[tone]}`}>
                      <CalendarClock className="size-3.5" aria-hidden />
                      {countdownLabel(p.invitation.state, p.invitation.daysLeft)}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {p.invitation.sentAt ? `Sent ${fmtDate(p.invitation.sentAt)}` : 'Never sent'}
                      {p.invitation.expiresAt && !needsResend(p.invitation.state) ? ` · until ${fmtDate(p.invitation.expiresAt)}` : ''}
                    </span>
                  </div>
                  {mayResend && (
                    <button
                      type="button"
                      onClick={() => void resend(p)}
                      disabled={sending !== null}
                      className={`${secondaryBtn} shrink-0 px-2.5 py-1.5 text-xs ${needsResend(p.invitation.state) ? 'border-brand-300 text-brand-700 dark:text-brand-300' : ''}`}
                      aria-label={`Send the invitation again to ${p.email}`}
                    >
                      {sending === p.applicationId ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                      Send again
                    </button>
                  )}
                </li>
              );
            })}
            {people.length === 0 && (
              <li className="px-6 py-10 text-center text-sm text-muted-foreground">Nobody matches. Try another name, or show everyone.</li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'amber' | 'red' }) {
  const color = tone === 'red' ? 'text-red-700 dark:text-red-300' : tone === 'amber' ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-slate-100';
  return (
    <div className="bg-card px-5 py-3 sm:px-6">
      <p className={`text-xl font-semibold tabular-nums ${color}`}>{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
