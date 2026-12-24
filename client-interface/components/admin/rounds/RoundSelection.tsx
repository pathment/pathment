'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowRightLeft, CheckCircle2, Filter, Loader2, Search, Settings2, Target, Users } from 'lucide-react';
import { useApiQuery, useInvalidate } from '@/lib/query';
import { qk } from '@/lib/query/keys';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { Person } from '@/components/shared/Person';
import { Drawer } from '@/components/shared/Drawer';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { PlacementRows, type PlacementRow } from '@/components/shared/clan-suggest/PlacementRows';
import { ProgramPicker } from '@/components/admin/rounds/ProgramPicker';
import { ACTIVE_ONLY, type FacetKey } from '@/lib/clans/filter';
import { plannedBy, type ClanCardData } from '@/lib/clans/suggest';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import type { ScoreRow } from '@/lib/services/pool-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Chip, DECISION, EmptyState, ErrorNote, Spinner, field, panel, primaryBtn, pts, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Selection: who has done the work, who meets the bar, who goes where.
 *
 *   1. The criteria are set once, in Manage round → Selection & settings:
 *      a minimum score and a minimum share of work approved.
 *   2. This list shows every candidate with how much of their work is done
 *      and what they have scored, both as a percentage, and whether that
 *      meets the criteria. Filter by level, by the criteria and by decision.
 *   3. Tick people and decide — or "Select everyone who meets the criteria".
 *   4. Move the selected into a clan, of this programme or another. That is the placement:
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

  // Seats and suggestions change with every decision and move, so all of the round's reads go stale.
  const invalidate = useInvalidate();
  const refresh = async () => { await invalidate(qk.round.detail(round.id)); onChange(); };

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
          programId={round.programId}
          targetCount={round.settings.targetClanIds?.length || 0}
          people={pickedRows}
          onClose={() => setMoving(false)}
          onDone={async () => { setMoving(false); setPicked(new Set()); await refresh(); }}
        />
      )}
    </div>
  );
}

const FACETS: FacetKey[] = ['kind', 'state', 'availability', 'audience', 'level'];

function Bar({ pct }: { pct: number }) {
  return (
    <div className="mb-1 h-1.5 w-28 overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-brand-500'}`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}

/**
 * Move the chosen candidates into clans.
 *
 * It opens on the clans chosen for the round (or its programme's), and any
 * other programme is one menu away. A clan picked by hand stays picked when
 * the programme changes, so one batch can be spread over several programmes;
 * everybody else follows the suggestions of the programme on screen.
 *
 * Every person arrives with a suggested clan, by the same rules every
 * placement screen uses (their level, then their gender, then the lightest
 * clan), so "Spread as suggested" places a mixed batch in one click: girls into
 * girls' clans, boys into boys', nobody over a clan's limit. "All into one
 * clan" is the other way, for when the admin already knows where they go.
 * Moving selects anybody not yet selected, then places each person; whoever
 * cannot be placed is named and stays here.
 */
function MoveToClan({ roundId, programId, targetCount, people, onClose, onDone }: {
  roundId: string; programId: string; targetCount: number; people: View[]; onClose: () => void; onDone: () => void | Promise<void>;
}) {
  const memberIds = useMemo(() => people.map((p) => p.memberId), [people]);
  // '' is the clans chosen for this round; otherwise a programme.
  const [viewing, setViewing] = useState(targetCount ? '' : programId);
  const destinations = useApiQuery({
    queryKey: qk.round.destinations(roundId, programId),
    queryFn: () => roundApi.destinations(roundId, programId),
    errorMessage: 'Could not load the programmes',
  });
  const preview = useApiQuery({
    queryKey: qk.round.placementFor(roundId, viewing || null, memberIds),
    queryFn: () => roundApi.placementPreviewFor(roundId, memberIds, viewing || null),
    errorMessage: 'Could not load the clans',
  });
  const clans = useMemo(() => preview.data?.clans || [], [preview.data]);
  const suggestions = useMemo(() => preview.data?.rows || [], [preview.data]);
  const [mode, setMode] = useState<'spread' | 'one'>(people.length > 1 ? 'spread' : 'one');
  const [plan, setPlan] = useState<Record<string, string | null>>({});
  const [oneClanId, setOneClanId] = useState('');
  // Clans picked by hand, kept so they still have a name in another programme.
  const [pickedClans, setPickedClans] = useState<Record<string, ClanCardData>>({});
  const [saving, setSaving] = useState(false);

  // The clans on screen, plus any picked by hand in another programme.
  const menuClans = useMemo<ClanCardData[]>(() => {
    const here = new Set(clans.map((c) => c.id));
    const elsewhere = [...new Set(Object.values(plan))].filter((id): id is string => !!id && !here.has(id));
    return [...clans, ...elsewhere.map((id) => pickedClans[id]).filter(Boolean)];
  }, [clans, plan, pickedClans]);
  const manyPrograms = new Set(menuClans.map((c) => c.programId)).size > 1;
  const viewingName = destinations.data?.programs.find((p) => p.id === viewing)?.name;
  const boardTitle = viewing ? (viewingName ? `${viewingName} clans` : 'Clans') : 'Clans chosen for this round';
  const leading = useMemo(() => (targetCount
    ? [{ value: '', label: 'Clans chosen for this round', meta: `${targetCount} clan${targetCount === 1 ? '' : 's'}` }]
    : []), [targetCount]);

  const suggestedFor = useMemo(() => new Map(suggestions.map((r) => [r.memberId, r])), [suggestions]);
  // For "all into one": the clan most of them were suggested for.
  const commonPick = useMemo(() => {
    const counts = plannedBy(suggestions.map((r) => ({ clanId: r.proposedClanId })));
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  }, [suggestions]);
  const one = people.length === 1 ? suggestedFor.get(people[0].memberId) : null;
  const chosenOne = oneClanId || commonPick || '';

  const pick = (key: string, clanId: string | null) => {
    const clan = clanId ? menuClans.find((c) => c.id === clanId) : null;
    if (clan) setPickedClans((prev) => ({ ...prev, [clan.id]: clan }));
    setPlan((prev) => ({ ...prev, [key]: clanId }));
  };
  const switchProgram = (next: string) => { setViewing(next); setOneClanId(''); };

  const rows: PlacementRow[] = people.map((p) => {
    const s = suggestedFor.get(p.memberId);
    return {
      key: p.memberId,
      person: { id: p.memberId, name: p.name, email: p.email, avatarUrl: p.avatarUrl },
      detail: [p.level, s?.gender].filter(Boolean).join(' · ') || p.email,
      clanId: p.memberId in plan ? plan[p.memberId] : s?.proposedClanId ?? null,
      suggestedClanId: s?.proposedClanId ?? null,
      reason: s?.reason ?? (preview.loading ? 'Working out a clan…' : null),
      fit: s?.fit ?? null,
    };
  });
  const groups = mode === 'one'
    ? (chosenOne ? [{ clanId: chosenOne, ids: memberIds }] : [])
    : Object.entries(rows.reduce<Record<string, string[]>>((acc, r) => {
      if (r.clanId) (acc[r.clanId] ||= []).push(r.key);
      return acc;
    }, {})).map(([clanId, ids]) => ({ clanId, ids }));
  const moving = groups.reduce((n, g) => n + g.ids.length, 0);

  const move = async () => {
    if (!moving) return;
    setSaving(true);
    let placed = 0;
    const failed: { reason?: string | null }[] = [];
    try {
      // One call per clan: the same move the single-clan path makes.
      for (const g of groups) {
        const out = await roundApi.moveToClan(roundId, g.ids, g.clanId);
        placed += out.summary.placed ?? 0;
        failed.push(...out.results.filter((r) => r.result === 'failed'));
      }
      if (failed.length) {
        const why = [...new Set(failed.map((f) => f.reason).filter(Boolean))].slice(0, 2).join(' · ');
        toast.warning(`${placed} moved, ${failed.length} could not be`, { description: why });
      } else {
        toast.success(`${placed} moved into ${groups.length === 1 ? 'the clan' : `${groups.length} clans`}`);
      }
      await onDone();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, placed ? `${placed} moved before it failed` : 'Could not move them'));
      setSaving(false);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width="xl"
      title="Move to clan"
      subtitle={`${people.length} candidate${people.length === 1 ? '' : 's'} · anybody not yet selected is selected on the way`}
      footer={(dismiss) => (
        <div className="flex justify-end gap-2">
          <button onClick={dismiss} className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-muted">Cancel</button>
          <button onClick={move} disabled={!moving || saving} className={primaryBtn}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRightLeft className="h-4 w-4" />} Move {moving}
          </button>
        </div>
      )}
    >
      <div className="space-y-4">
        {people.length > 1 && (
          <div className="inline-flex rounded-lg border border-border p-0.5 text-sm" role="group" aria-label="How to move them">
            <button type="button" onClick={() => setMode('spread')} aria-pressed={mode === 'spread'}
              className={`rounded-md px-3 py-1.5 ${mode === 'spread' ? 'bg-brand-600 text-white' : 'text-slate-600'}`}>
              Spread as suggested
            </button>
            <button type="button" onClick={() => setMode('one')} aria-pressed={mode === 'one'}
              className={`rounded-md px-3 py-1.5 ${mode === 'one' ? 'bg-brand-600 text-white' : 'text-slate-600'}`}>
              All into one clan
            </button>
          </div>
        )}

        <div>
          <p className="mb-1 text-sm font-medium text-slate-700">Programme</p>
          <ProgramPicker destinations={destinations.data} value={viewing} onChange={switchProgram} leading={leading} disabled={saving} />
          {destinations.error && <p className="mt-1 text-xs text-rose-700">{destinations.error}</p>}
        </div>

        {preview.error && !preview.data ? <ErrorNote>{preview.error}</ErrorNote> : preview.loading && !preview.data ? <Spinner /> : mode === 'spread' ? (
          <>
            <PlacementRows rows={rows} clans={menuClans} onChange={pick} limit={0} showProgram={manyPrograms} busy={saving} />
            <ClanBoard
              key={viewing}
              clans={clans}
              planned={plannedBy(rows)}
              title={boardTitle}
              showProgram={!viewing}
              initialFilters={ACTIVE_ONLY}
              facets={FACETS}
              scroll
              collapsible
              defaultOpen={false}
              unplaced={rows.filter((r) => !r.clanId).length}
            />
          </>
        ) : (
          <ClanBoard
            key={viewing}
            clans={clans}
            title={boardTitle}
            showProgram={!viewing}
            initialFilters={ACTIVE_ONLY}
            facets={FACETS}
            scroll
            emptyText="This programme has no clans to place into yet. Choose another programme above."
            suggestedId={one?.proposedClanId ?? commonPick}
            value={chosenOne}
            onChange={(c) => setOneClanId(c.id)}
            disabledReason={(c) => c.problem || null}
            planned={chosenOne ? { [chosenOne]: people.length } : {}}
            fits={one?.proposedClanId && one.fit ? { [one.proposedClanId]: one.fit } : {}}
            description={one ? one.reason : 'Suggested: where most of them would go.'}
          />
        )}
        <p className="text-xs text-muted-foreground">
          Each person joins the clan and is enrolled in its programme (a standing clan enrols nobody), and the clan&apos;s
          mentors are told. A full clan, or one
          with no lead mentor, fails that person only. They stay here and the reason is shown.
        </p>
      </div>
    </Drawer>
  );
}
