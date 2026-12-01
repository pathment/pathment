'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowRightLeft, CheckCircle2, Filter, Loader2, Search, Settings2, Target, Users } from 'lucide-react';
import { useApiQuery } from '@/lib/query';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { Person } from '@/components/shared/Person';
import { Drawer } from '@/components/shared/Drawer';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import type { ScoreRow } from '@/lib/services/pool-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Chip, DECISION, EmptyState, Spinner, field, panel, primaryBtn, pts, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Selection: who has done the work, who meets the bar, who goes where.
 *
 *   1. The criteria are set once, in Manage round → Selection & settings:
 *      a minimum score and a minimum share of work approved.
 *   2. This list shows every candidate with how much of their work is done
 *      and what they have scored, both as a percentage, and whether that
 *      meets the criteria. Filter by level, by the criteria and by decision.
 *   3. Tick people and decide — or "Select everyone who meets the criteria".
 *   4. Move the selected into a clan of the programme. That is the placement:
 *      enrolment, clan membership and the mentee profile, one by one, so a
 *      full clan fails that person only and says why.
 */

type Row = ScoreRow & { userId?: string | null; level?: string | null; decision?: string | null };

interface View {
  memberId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  level: string | null;
  decision: string | null;
  given: number;
  done: number;
  donePct: number;
  total: number;
  possible: number;
  scorePct: number;
  meets: boolean;
  placed: { id: string; name: string } | null;
  placementStatus: string | null;
}

const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export function RoundSelection({ data, onChange, canSelect, onManage }: {
  data: RoundDetail; onChange: () => void; canSelect: boolean; onManage: () => void;
}) {
  const { round, candidates } = data;
  const confirm = useConfirm();
  const criteria = round.settings.criteria || { minScorePct: 0, minDonePct: 0 };
  const closed = round.status === 'archived' || Boolean(round.frozenAt);

  const scores = useApiQuery({
    queryKey: ['rounds', round.id, 'scores'],
    queryFn: () => roundApi.scores(round.id),
    errorMessage: 'Could not load the scores',
  });

  const [search, setSearch] = useState('');
  const [level, setLevel] = useState('all');
  const [bar, setBar] = useState<'all' | 'meets' | 'below'>('all');
  const [decision, setDecision] = useState('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);

  const levelLabel = (key: string | null) => (key ? round.cohort?.levels.find((l) => l.key === key)?.label || key : null);

  /** One row per candidate, with the two percentages the criteria are about. */
  const rows: View[] = useMemo(() => {
    const byMember = new Map(candidates.map((c) => [c.memberId, c]));
    return ((scores.data?.rows || []) as Row[]).map((r) => {
      const mine = r.components.filter((w) => w.status !== 'not_targeted' && w.status !== 'no_work');
      const given = mine.filter((w) => w.status !== 'not_assigned').length;
      const done = mine.filter((w) => w.status === 'scored').length;
      const donePct = pctOf(done, given);
      const scorePct = pctOf(r.total, r.possible);
      const c = byMember.get(r.memberId);
      return {
        memberId: r.memberId,
        name: r.name,
        email: r.email,
        avatarUrl: r.avatarUrl || null,
        level: r.level ?? c?.level ?? null,
        decision: c?.decision ?? r.decision ?? null,
        given,
        done,
        donePct,
        total: r.total,
        possible: r.possible,
        scorePct,
        meets: given > 0 && scorePct >= criteria.minScorePct && donePct >= criteria.minDonePct,
        placed: c?.placedClan || null,
        placementStatus: c?.placementStatus || null,
      };
    }).sort((a, b) => b.scorePct - a.scorePct || b.donePct - a.donePct || a.name.localeCompare(b.name));
  }, [scores.data, candidates, criteria.minScorePct, criteria.minDonePct]);

  const levels = useMemo(() => [...new Set(rows.map((r) => r.level).filter(Boolean))] as string[], [rows]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) =>
      (level === 'all' || (level === 'none' ? !r.level : r.level === level))
      && (bar === 'all' || (bar === 'meets' ? r.meets : !r.meets))
      && (decision === 'all'
        || (decision === 'placed' ? r.placementStatus === 'placed'
          : decision === 'undecided' ? !r.decision
            : r.decision === decision && r.placementStatus !== 'placed'))
      && (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q)));
  }, [rows, search, level, bar, decision]);

  const counts = useMemo(() => ({
    meets: rows.filter((r) => r.meets).length,
    selected: rows.filter((r) => r.decision === 'selected' && r.placementStatus !== 'placed').length,
    placed: rows.filter((r) => r.placementStatus === 'placed').length,
  }), [rows]);

  const pickable = (r: View) => r.placementStatus !== 'placed' && !['withdrawn', 'disqualified'].includes(r.decision || '');
  const pickedRows = rows.filter((r) => picked.has(r.memberId));
  const allShownPicked = shown.filter(pickable).length > 0 && shown.filter(pickable).every((r) => picked.has(r.memberId));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setPicked((p) => {
    const n = new Set(p);
    const ids = shown.filter(pickable).map((r) => r.memberId);
    if (allShownPicked) ids.forEach((id) => n.delete(id)); else ids.forEach((id) => n.add(id));
    return n;
  });

  const refresh = async () => { await scores.refetch(); onChange(); };

  const decide = async (memberIds: string[], to: 'selected' | 'waitlisted' | 'not_selected' | null) => {
    if (!memberIds.length) return;
    setBusy(true);
    try {
      const out = await roundApi.decide(round.id, memberIds, to);
      toast.success(to
        ? `${out.changed} marked ${DECISION[to].label.toLowerCase()}${out.skipped ? ` · ${out.skipped} unchanged` : ''}`
        : `${out.changed} undecided again`);
      setPicked(new Set());
      await refresh();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save the decision'));
    } finally {
      setBusy(false);
    }
  };

  const selectEveryoneWhoMeets = async () => {
    const ids = rows.filter((r) => r.meets && pickable(r) && r.decision !== 'selected').map((r) => r.memberId);
    if (!ids.length) { toast.info('Everybody who meets the criteria is already selected'); return; }
    const ok = await confirm({
      title: `Select ${ids.length} candidate${ids.length === 1 ? '' : 's'}?`,
      description: `Everybody scoring at least ${criteria.minScorePct}% with at least ${criteria.minDonePct}% of their work approved. They are told they were selected.`,
      confirmLabel: 'Select them',
    });
    if (ok) await decide(ids, 'selected');
  };

  if (scores.loading && !scores.data) return <Spinner />;
  if (scores.error && !scores.data) return <p className="text-sm text-rose-700">{scores.error}</p>;

  if (!scores.data?.work.length) {
    return (
      <section className={panel}>
        <EmptyState
          title="No work to select on yet"
          text="Candidates are selected on the work they do, so set some work for each level first (Manage round → Work by level)."
        />
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {/* The criteria, and the one-click way to act on them. */}
      <section className={`${panel} p-5 sm:px-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Target className="h-4 w-4 text-brand-600" aria-hidden="true" /> Selection criteria
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <Chip cls="bg-muted text-slate-700 border-border">Score ≥ {criteria.minScorePct}%</Chip>
              <Chip cls="bg-muted text-slate-700 border-border">Work done ≥ {criteria.minDonePct}%</Chip>
              <Chip cls="bg-muted text-slate-700 border-border">{round.settings.quota} place{round.settings.quota === 1 ? '' : 's'}</Chip>
              <button onClick={onManage} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:text-brand-800">
                <Settings2 className="h-3.5 w-3.5" /> Change
              </button>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {counts.meets} meet the criteria · {counts.selected} selected · {counts.placed} moved to a clan
            </p>
          </div>
          {canSelect && !closed && (
            <button onClick={selectEveryoneWhoMeets} disabled={busy} className={primaryBtn}>
              <CheckCircle2 className="h-4 w-4" /> Select everyone who meets them
            </button>
          )}
        </div>
      </section>

      <section className={panel}>
        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2 p-4 sm:px-6">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or email" aria-label="Search candidates" className={`${field} pl-9`} />
          </div>
          <Filter className="h-4 w-4 text-slate-400" aria-hidden="true" />
          <select value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level" className={`${field} w-auto`}>
            <option value="all">Every level</option>
            {levels.map((l) => <option key={l} value={l}>{levelLabel(l)}</option>)}
            <option value="none">No level</option>
          </select>
          <select value={bar} onChange={(e) => setBar(e.target.value as typeof bar)} aria-label="Criteria" className={`${field} w-auto`}>
            <option value="all">Everyone</option>
            <option value="meets">Meets the criteria</option>
            <option value="below">Below the criteria</option>
          </select>
          <select value={decision} onChange={(e) => setDecision(e.target.value)} aria-label="Decision" className={`${field} w-auto`}>
            <option value="all">Any decision</option>
            <option value="undecided">Undecided</option>
            <option value="selected">Selected</option>
            <option value="waitlisted">Waitlisted</option>
            <option value="not_selected">Not selected</option>
            <option value="placed">Moved to a clan</option>
          </select>
        </div>

        {/* What to do with the ticked ones. */}
        {canSelect && !closed && picked.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border bg-brand-50/60 px-4 py-2.5 sm:px-6 dark:bg-brand-500/10">
            <span className="text-sm font-medium text-slate-800">{picked.size} chosen</span>
            <button onClick={() => void decide([...picked], 'selected')} disabled={busy} className={secondaryBtn}>Select</button>
            <button onClick={() => void decide([...picked], 'waitlisted')} disabled={busy} className={secondaryBtn}>Waitlist</button>
            <button onClick={() => void decide([...picked], 'not_selected')} disabled={busy} className={secondaryBtn}>Not selected</button>
            <button onClick={() => void decide([...picked], null)} disabled={busy} className={secondaryBtn}>Undecide</button>
            <button onClick={() => setMoving(true)} disabled={busy} className={`${primaryBtn} ml-auto`}>
              <ArrowRightLeft className="h-4 w-4" /> Move to clan
            </button>
            {busy && <Loader2 className="h-4 w-4 animate-spin text-brand-600" />}
          </div>
        )}

        {shown.length === 0 ? (
          <EmptyState icon={Users} title="Nobody matches" text="Try another search or filter." />
        ) : (
          <div className="overflow-x-auto border-t border-border">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  {canSelect && !closed && (
                    <th className="w-10 px-4 py-2 sm:px-6">
                      <input type="checkbox" checked={allShownPicked} onChange={toggleAll} aria-label="Choose everyone shown" className="rounded border-border text-brand-600" />
                    </th>
                  )}
                  <th className="px-3 py-2 font-medium">Candidate</th>
                  <th className="px-3 py-2 font-medium">Level</th>
                  <th className="px-3 py-2 font-medium">Work done</th>
                  <th className="px-3 py-2 font-medium">Score</th>
                  <th className="px-3 py-2 font-medium">Criteria</th>
                  <th className="px-3 py-2 font-medium">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.map((r) => (
                  <tr key={r.memberId} className={picked.has(r.memberId) ? 'bg-brand-50/40 dark:bg-brand-500/5' : ''}>
                    {canSelect && !closed && (
                      <td className="px-4 py-2.5 sm:px-6">
                        <input
                          type="checkbox" checked={picked.has(r.memberId)} disabled={!pickable(r)}
                          onChange={() => toggle(r.memberId)} aria-label={`Choose ${r.name}`}
                          className="rounded border-border text-brand-600 disabled:opacity-40"
                        />
                      </td>
                    )}
                    <td className="px-3 py-2.5"><Person person={{ name: r.name, email: r.email, avatarUrl: r.avatarUrl }} /></td>
                    <td className="px-3 py-2.5 text-slate-600">{levelLabel(r.level) || <span className="text-slate-400">No level</span>}</td>
                    <td className="px-3 py-2.5">
                      <Bar pct={r.donePct} />
                      <span className="text-xs text-muted-foreground tabular-nums">{r.done} of {r.given} approved · {r.donePct}%</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <Bar pct={r.scorePct} />
                      <span className="text-xs text-muted-foreground tabular-nums">{pts(r.total)} of {pts(r.possible)} · {r.scorePct}%</span>
                    </td>
                    <td className="px-3 py-2.5">
                      {r.meets
                        ? <Chip cls="bg-emerald-50 text-emerald-700 border-emerald-200">Meets</Chip>
                        : <Chip cls="bg-muted text-slate-500 border-border">{r.given ? 'Below' : 'No work yet'}</Chip>}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.placementStatus === 'placed'
                        ? <Chip cls="bg-emerald-50 text-emerald-700 border-emerald-200">In {r.placed?.name || 'a clan'}</Chip>
                        : r.decision
                          ? <Chip cls={DECISION[r.decision]?.cls || ''}>{DECISION[r.decision]?.label || r.decision}</Chip>
                          : <span className="text-xs text-slate-400">Undecided</span>}
                      {r.placementStatus === 'failed' && <span className="ml-1 text-xs text-rose-600">move failed</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {moving && (
        <MoveToClan
          roundId={round.id}
          people={pickedRows}
          onClose={() => setMoving(false)}
          onDone={async () => { setMoving(false); setPicked(new Set()); await refresh(); }}
        />
      )}
    </div>
  );
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="mb-1 h-1.5 w-28 overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-brand-500'}`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}

/**
 * Choose a clan, and move the chosen candidates into it.
 *
 * The clans are the programme's own, with how full each is and why one cannot
 * take anybody (full, no lead mentor, closed). Moving selects anybody not yet
 * selected, then places each person; whoever cannot be placed is named.
 */
function MoveToClan({ roundId, people, onClose, onDone }: {
  roundId: string; people: View[]; onClose: () => void; onDone: () => void | Promise<void>;
}) {
  const preview = useApiQuery({
    queryKey: ['rounds', roundId, 'placement'],
    queryFn: () => roundApi.placementPreview(roundId),
    errorMessage: 'Could not load the clans',
  });
  const [clanId, setClanId] = useState('');
  const [saving, setSaving] = useState(false);
  const clans = preview.data?.clans || [];

  const move = async () => {
    if (!clanId) return;
    setSaving(true);
    try {
      const out = await roundApi.moveToClan(roundId, people.map((p) => p.memberId), clanId);
      const failed = out.results.filter((r) => r.result === 'failed');
      if (failed.length) {
        const why = [...new Set(failed.map((f) => f.reason).filter(Boolean))].slice(0, 2).join(' · ');
        toast.warning(`${out.summary.placed ?? 0} moved, ${failed.length} could not be`, { description: why });
      } else {
        toast.success(`${out.summary.placed ?? 0} moved into the clan`);
      }
      await onDone();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not move them'));
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title="Move to clan"
      subtitle={`${people.length} candidate${people.length === 1 ? '' : 's'} · anybody not yet selected is selected on the way`}
      footer={(dismiss) => (
        <div className="flex justify-end gap-2">
          <button onClick={dismiss} className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-muted">Cancel</button>
          <button onClick={move} disabled={!clanId || saving} className={primaryBtn}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRightLeft className="h-4 w-4" />} Move {people.length}
          </button>
        </div>
      )}
    >
      <div className="space-y-4">
        <ul className="flex flex-wrap gap-1.5">
          {people.slice(0, 12).map((p) => (
            <li key={p.memberId} className="rounded-full bg-muted px-2.5 py-1 text-xs text-slate-700">{p.name}</li>
          ))}
          {people.length > 12 && <li className="px-1 py-1 text-xs text-muted-foreground">+{people.length - 12} more</li>}
        </ul>

        {preview.loading && !preview.data ? <Spinner /> : clans.length === 0 ? (
          <p className="text-sm text-muted-foreground">This programme has no clans to move people into yet.</p>
        ) : (
          <div className="space-y-2" role="radiogroup" aria-label="Clan">
            {clans.map((c) => {
              const problem = (c as { problem?: string | null }).problem || null;
              const room = c.room;
              const tooSmall = room !== null && room < people.length;
              return (
                <label
                  key={c.id}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors ${clanId === c.id ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/10' : 'border-border hover:border-slate-300'} ${problem ? 'opacity-60' : ''}`}
                >
                  <input type="radio" name="clan" value={c.id} checked={clanId === c.id} onChange={() => setClanId(c.id)} className="text-brand-600" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{c.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.fill} in it{c.cap ? ` · ${room} place${room === 1 ? '' : 's'} left of ${c.cap}` : ' · no limit'}
                      {problem ? ` · ${problem}` : tooSmall ? ' · not enough room for everybody' : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Each person gets an enrolment and a place in the clan, and the clan&apos;s mentors are told. A full clan, or one
          with no lead mentor, fails that person only — they stay here and the reason is shown.
        </p>
      </div>
    </Drawer>
  );
}
