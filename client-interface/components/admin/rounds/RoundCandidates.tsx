'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { CheckCircle2, ExternalLink, Loader2, Search, Send, TriangleAlert, UsersRound } from 'lucide-react';
import { Person } from '@/components/shared/Person';
import { MenteeCarousel } from '@/components/mentor/attendance/MenteeCarousel';
import { RoundFace } from '@/components/admin/rounds/RoundFace';
import { AssignWorkDrawer } from '@/components/admin/rounds/AssignWorkDrawer';
import { OpenClanReview } from '@/components/admin/rounds/OpenClanReview';
import { RoundCandidateWork } from '@/components/admin/rounds/RoundCandidateWork';
import { ExtendEveryone } from '@/components/admin/rounds/ExtendEveryone';
import { workspacePath } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { roundApi, type RoundCandidate, type RoundDetail } from '@/lib/services/round-api';
import { RoundCandidateDrawer } from './RoundCandidateDrawer';
import { Chip, DECISION, EmptyState, PanelHeader, field, panel, pts, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Who is in the round, and what each of them is waiting on.
 *
 * A candidate's level is the only thing an operator changes here, and it is
 * the thing that decides everything else: changing it hands them that level's
 * work, counted from the moment of the change, and leaves what they have
 * already done alone.
 *
 * The row for somebody who has been given NOTHING says why in plain words
 * rather than showing an empty progress line. Two causes, both silent on the
 * candidate's side, both fixable from here or from Work by level.
 */

const NO_WORK: Record<string, { text: string; hint: string }> = {
  no_work_set: {
    text: 'This round has no work yet',
    hint: 'Nobody has been given anything because no level has work set. Manage round → Work by level.',
  },
  no_level: {
    text: 'No level',
    hint: 'They have not been placed at a level, so they have been given nothing and told nothing.',
  },
  no_rule_for_level: {
    text: 'No work for their level',
    hint: 'This round sets no work for that level, so they have been given nothing and told nothing.',
  },
};

/** How far one candidate has got, as a line you can read at a glance. */
function Progress({ work }: { work: RoundCandidate['work'] }) {
  if (!work.assigned) return null;
  const done = work.scored;
  const pct = Math.round((done / work.assigned) * 100);
  return (
    <div className="min-w-32">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-slate-600 tabular-nums">{done} of {work.assigned} approved</span>
        {work.awaitingReview > 0 && <span className="font-medium text-amber-700 tabular-nums">{work.awaitingReview} to review</span>}
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function RoundCandidates({ data, onChange, canAssign, canReview }: {
  data: RoundDetail; onChange: () => void; canAssign: boolean; canReview: boolean;
}) {
  const { round, candidates } = data;
  /** Who is waiting on an answer about more time, by user id. */
  const waitingOnTime = new Set((data.extensions || []).map((e) => e.candidate?.id).filter(Boolean));
  const [search, setSearch] = useState('');
  const [onlyLevel, setOnlyLevel] = useState('all');
  const [busy, setBusy] = useState<string | null>(null);
  /**
   * Who is open below the row. Held by id rather than by the row itself, so
   * the panel keeps pointing at the same person when the roster refetches.
   */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);

  /**
   * The levels you may put somebody at: the intake's, which is where a level
   * comes from in the first place. A round with no intake falls back to the
   * levels its own rules name, so the picker is never empty when work is set.
   */
  const levelOptions = useMemo(() => {
    const fromIntake = (round.cohort?.levels || []).map((l) => ({ key: l.key, label: l.label || l.key }));
    if (fromIntake.length) return fromIntake;
    return [...new Set(round.levelRules.map((r) => r.level))].map((key) => ({ key, label: key }));
  }, [round.cohort, round.levelRules]);

  const labelOf = (key: string | null) => (key ? levelOptions.find((l) => l.key === key)?.label || key : null);

  /*
   * Who is showing below the row: the one picked, falling back to the first
   * face so the panel is never blank beside a row of people. Resolved from
   * the current roster so a refetch cannot leave it pointing at a stale copy.
   */
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return candidates.filter((c) =>
      (onlyLevel === 'all'
        || (onlyLevel === 'none' ? !c.level : c.level === onlyLevel))
      && (!q || c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)));
  }, [candidates, search, onlyLevel]);

  const picked = useMemo(
    () => shown.find((c) => c.memberId === pickedId) || shown[0] || null,
    [shown, pickedId],
  );

  const setLevel = async (c: RoundCandidate, level: string) => {
    if (!c.userId) return;
    setBusy(c.memberId);
    try {
      const out = await roundApi.setMemberLevel(round.id, c.userId, level || null);
      toast.success(out.assigned
        ? `Level changed. ${out.assigned} piece${out.assigned === 1 ? '' : 's'} of work handed out.`
        : 'Level changed. There is no work set for that level, so nothing was handed out.');
      onChange();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not change the level'));
    } finally {
      setBusy(null);
    }
  };

  const withoutWork = candidates.filter((c) => c.noWorkReason).length;

  return (
    <section className={panel}>
      <PanelHeader
        icon={UsersRound}
        title="Candidates"
        count={candidates.length}
        subtitle={withoutWork
          ? `${withoutWork} of them have been given nothing — the reason is on their row.`
          : 'Everyone in the running. Open one to give them work, take a piece back, or answer a request for more time.'}
        actions={(
          <div className="flex flex-wrap items-center gap-3">
            {canAssign && (
              <button onClick={() => setAssigning(true)} className={`${secondaryBtn} shrink-0`}>
                <Send className="h-4 w-4" /> Assign work
              </button>
            )}
            {canAssign && (
              <ExtendEveryone
                roundId={round.id}
                levels={(round.cohort?.levels || []).filter((l) => data.levels.includes(l.key))}
                onDone={onChange}
              />
            )}
            {/* The real clan review screen, on this round. */}
            <OpenClanReview data={data} onChange={onChange} />
            <Link href={workspacePath(`/admin/clans?clan=${round.id}`)} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:text-brand-800">
              Open the clan <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
        )}
      />

      <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3 sm:px-6">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or email"
            aria-label="Search candidates"
            className={`${field} pl-9`}
          />
        </div>
        <select value={onlyLevel} onChange={(e) => setOnlyLevel(e.target.value)} aria-label="Filter by level" className={`${field} w-auto`}>
          <option value="all">Every level</option>
          {levelOptions.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
          <option value="none">No level</option>
        </select>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          title={candidates.length ? 'Nobody matches' : 'No candidates yet'}
          text={candidates.length
            ? 'Try another search, or a different level.'
            : round.cohort
              ? `Applicants to ${round.cohort.name} arrive here once their level is confirmed.`
              : 'Attach an intake from Manage round, and its applicants arrive here once their level is confirmed.'}
        />
      ) : (
        <>
          {/*
            The row of faces, then the one you picked underneath — the same
            motion as clan review, because stepping through a round and
            stepping through a clan review are the same job.
          */}
          <div className="border-t border-border">
            <MenteeCarousel>
              {shown.map((c) => (
                <RoundFace
                  key={c.memberId}
                  candidate={c}
                  isActive={picked?.memberId === c.memberId}
                  waitingOnTime={Boolean(c.userId && waitingOnTime.has(c.userId))}
                  onClick={() => setPickedId(c.memberId)}
                />
              ))}
            </MenteeCarousel>
          </div>

          {picked && (
            <div className="space-y-4 border-t border-border p-5 sm:p-6">
              {/* The things about them that belong to the ROUND rather than to
                  their work: their level, their standing, their score. */}
              <div className="flex flex-wrap items-center gap-2">
                {canAssign && picked.userId ? (
                  <div className="flex items-center gap-1.5">
                    <label className="text-xs text-muted-foreground" htmlFor="picked-level">Level</label>
                    <select
                      id="picked-level"
                      value={picked.level || ''}
                      disabled={busy === picked.memberId}
                      onChange={(e) => setLevel(picked, e.target.value)}
                      className={`${field} w-44`}
                    >
                      <option value="">No level</option>
                      {levelOptions.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
                      {picked.level && !levelOptions.some((l) => l.key === picked.level) && (
                        <option value={picked.level}>{picked.level}</option>
                      )}
                    </select>
                    {busy === picked.memberId && <Loader2 className="h-4 w-4 animate-spin text-brand-600" />}
                  </div>
                ) : (
                  <Chip cls="bg-muted text-slate-600 border-border">{labelOf(picked.level) || 'No level'}</Chip>
                )}

                {picked.placementStatus === 'placed' ? (
                  <Chip cls="bg-emerald-50 text-emerald-700 border-emerald-200">
                    <CheckCircle2 className="mr-1 h-3 w-3" /> {picked.placedClan?.name || 'Placed'}
                  </Chip>
                ) : picked.decision ? (
                  <Chip cls={DECISION[picked.decision]?.cls || ''}>{DECISION[picked.decision]?.label || picked.decision}</Chip>
                ) : (
                  <Chip cls="bg-muted text-slate-500 border-border">In the running</Chip>
                )}
                {picked.totalScore !== null && (
                  <span className="text-sm font-medium text-slate-700 tabular-nums">{pts(picked.totalScore)}</span>
                )}
                <span className="ml-auto"><Progress work={picked.work} /></span>
              </div>

              {picked.noWorkReason && NO_WORK[picked.noWorkReason] && (
                <p className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-3 text-xs text-amber-800">
                  <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    <span className="font-medium">{NO_WORK[picked.noWorkReason].text}.</span>{' '}
                    {NO_WORK[picked.noWorkReason].hint}
                  </span>
                </p>
              )}

              {/*
                Their work, through the mentor's own task and assign drawers.
                The round's own panel below keeps what is round-specific: the
                requests for more time, waiting on a person to answer.
              */}
              <RoundCandidateWork
                key={`${picked.memberId}-work`}
                round={round}
                candidate={picked}
                onChange={onChange}
                canAssign={canAssign}
              />

              {picked.userId && (
                <RoundCandidateDrawer
                  key={picked.memberId}
                  round={round}
                  candidate={picked}
                  onClose={() => undefined}
                  onChange={onChange}
                  canAssign={false}
                  canReview={canReview}
                  inline
                />
              )}
            </div>
          )}
        </>
      )}
      {assigning && (
        <AssignWorkDrawer data={data} onClose={() => setAssigning(false)} onDone={onChange} />
      )}
    </section>
  );
}
