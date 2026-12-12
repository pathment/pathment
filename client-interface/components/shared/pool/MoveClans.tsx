'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowDown, ArrowRight, Check, CheckCircle2, ChevronDown, Loader2, Merge, Plus, ShieldCheck, Shuffle, Split, TriangleAlert, Users2, XCircle,
} from 'lucide-react';
import { qk, useApiQuery, STALE, useInvalidate } from '@/lib/query';
import {
  clanMoveApi, type ClanMove, type MovableClan, type MovingMentee,
} from '@/lib/services/handover-pool-api';
import { ClanCard } from '@/components/shared/clan-suggest/ClanCard';
import { Drawer } from '@/components/shared/Drawer';
import { ClanFilterBar } from '@/components/shared/clan-suggest/ClanFilterBar';
import { NO_FILTERS, filterClans, type ClanFilters } from '@/lib/clans/filter';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { ClanAudienceField } from '@/components/shared/clan-suggest/ClanAudienceField';
import { Person, personOptions } from '@/components/shared/Person';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { audienceLabel, setAudienceTags, type Audience } from '@/lib/clans/suggest';
import { overfilled, splitByGender, spreadEvenly } from '@/lib/clans/spreadMove';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

/**
 * Move clans — a whole clan's mentees, with their work, into another clan.
 *
 * The screen for what scripts/merge-clans-into-clan.js does: each mentee joins
 * the target the way a standing clan is joined, and their tasks, submissions
 * (attachments included), feedback, roadmap progress and daily log come with
 * them. Unfinished work left in a live clan is closed there so it is never in
 * two review queues. Finished work in the old clan is never touched.
 *
 * Laid out as the four questions in the order they are asked — which clans,
 * who, into where, and "is this what you mean?" — with the answer to the last
 * one written out in words before the button, because a move is not something
 * to discover the size of afterwards. It runs in the background; the screen
 * follows it.
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One question of the move. Once answered it can fold to a single line — the
 * answer and a "Change" button — so the next question is in view without
 * scrolling past the last one.
 */
function Step({ n, title, hint, children, done = false, folded = false, summary, onToggle }: {
  n: number; title: string; hint?: string; children: React.ReactNode; done?: boolean;
  folded?: boolean; summary?: React.ReactNode; onToggle?: () => void;
}) {
  return (
    <section className={`rounded-3xl border bg-card transition-shadow ${folded ? 'border-border p-4' : 'border-border p-5 shadow-sm'}`}>
      <header className={`flex items-start gap-3 ${folded ? '' : 'mb-4'}`}>
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? 'bg-brand-600 text-white' : 'bg-muted text-muted-foreground'}`}>
          {done ? <Check className="h-4 w-4" aria-hidden /> : n}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">{title}</span>
          {folded && summary
            ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{summary}</span>
            : hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
        </span>
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!folded}
            className="shrink-0 rounded-lg border border-border px-3 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            {folded ? 'Change' : 'Done'}
          </button>
        )}
      </header>
      {!folded && children}
    </section>
  );
}

export function MoveClans() {
  const invalidate = useInvalidate();
  const confirm = useConfirm();

  const [programId, setProgramId] = useState('');
  const [fromIds, setFromIds] = useState<string[]>([]);
  const [sourceFilters, setSourceFilters] = useState<ClanFilters>(NO_FILTERS);
  const [targetFilters, setTargetFilters] = useState<ClanFilters>(NO_FILTERS);
  // Answered steps fold to one line, so the next one is in view.
  // Who moves and where they go are planned in a drawer, on one screen.
  const [planning, setPlanning] = useState(false);
  const [whoFolded, setWhoFolded] = useState(true);
  const [leftBehind, setLeftBehind] = useState<Set<string>>(new Set());
  const [withMentors, setWithMentors] = useState(true);
  // What the moved mentees are emailed as the reason; null = not edited, use the standard one.
  const [message, setMessage] = useState<string | null>(null);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [toClanId, setToClanId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newLead, setNewLead] = useState('');
  const [newAudience, setNewAudience] = useState<Audience>(null);
  const [starting, setStarting] = useState(false);
  // One run per destination clan: several when the group is spread or split.
  const [moveIds, setMoveIds] = useState<string[]>([]);
  // Where they go: all into one clan, spread evenly over several, or girls and boys apart.
  const [layout, setLayout] = useState<'one' | 'spread' | 'gender'>('one');
  const [spreadIds, setSpreadIds] = useState<string[]>([]);
  const [girlsClanId, setGirlsClanId] = useState('');
  const [boysClanId, setBoysClanId] = useState('');
  const [unstated, setUnstated] = useState<'girls' | 'boys'>('boys');

  const { data: options, loading: optionsLoading } = useApiQuery({
    queryKey: qk.handoverPool.clanMoveOptions(programId || null),
    queryFn: () => clanMoveApi.options(programId || null),
    staleTime: STALE.short,
  });

  // Start on the first programme rather than an empty screen.
  useEffect(() => {
    if (!programId && options?.programs?.length) setProgramId(options.programs[0].id);
  }, [options, programId]);

  const { data: preview, loading: previewLoading } = useApiQuery({
    queryKey: qk.handoverPool.clanMovePreview(fromIds),
    queryFn: () => clanMoveApi.preview(fromIds),
    enabled: fromIds.length > 0,
    staleTime: STALE.short,
  });

  // Land on the suggestion each time the set of clans changes.
  useEffect(() => {
    if (!preview) return;
    setToClanId((current) => (current && preview.targets.some((t) => t.id === current && t.canReceive)
      ? current : preview.suggestedClanId));
    setLeftBehind(new Set());
    // Keep picks that can still take people; start the gender split on clans made for each.
    const open = preview.targets.filter((t) => t.canReceive);
    const keep = (id: string) => open.some((t) => t.id === id);
    setSpreadIds((ids) => ids.filter(keep));
    setGirlsClanId((id) => (keep(id) ? id : open.find((t) => t.audience === 'female')?.id || ''));
    setBoysClanId((id) => (keep(id) ? id : open.find((t) => t.audience === 'male')?.id || ''));
  }, [preview]);

  const { data: history } = useApiQuery({
    queryKey: qk.handoverPool.clanMoves,
    queryFn: () => clanMoveApi.list(),
    staleTime: STALE.short,
  });

  // This programme's clans; the filter bar counts and narrows from these.
  const programClans = useMemo(
    () => (options?.clans ?? []).filter((c) => !programId || c.programId === programId),
    [options, programId],
  );
  const sources = useMemo(
    () => filterClans(programClans, sourceFilters)
      // Clans with people first; empty clans are rarely what anyone means to move.
      .sort((a, b) => Number(b.seated > 0) - Number(a.seated > 0) || a.name.localeCompare(b.name)),
    [programClans, sourceFilters],
  );
  // Selecting "all shown" skips empty clans: there is nobody in them to move.
  const shownWithPeople = sources.filter((c) => c.seated > 0).map((c) => c.id);
  const allShownPicked = shownWithPeople.length > 0 && shownWithPeople.every((id) => fromIds.includes(id));
  const toggleAllShown = () => setFromIds((ids) => (allShownPicked
    ? ids.filter((id) => !shownWithPeople.includes(id))
    : [...new Set([...ids, ...shownWithPeople])]));

  const moving: MovingMentee[] = useMemo(
    () => (preview?.mentees ?? []).filter((m) => !leftBehind.has(m.id)),
    [preview, leftBehind],
  );
  const target: MovableClan | null = mode === 'existing'
    ? preview?.targets.find((t) => t.id === toClanId) ?? null : null;
  const targetName = mode === 'new' ? (newName.trim() || 'the new clan') : target?.name || 'the clan you pick';
  const openTasks = moving.reduce((n, m) => n + m.open, 0);
  const doneTasks = moving.reduce((n, m) => n + m.done, 0);
  const liveSources = (preview?.sources ?? []).filter((s) => !s.frozen);
  const receivable = useMemo(() => (preview?.targets ?? []).filter((t) => t.canReceive), [preview]);
  const allocation = useMemo(() => {
    if (layout === 'spread') return spreadEvenly(moving, receivable.filter((t) => spreadIds.includes(t.id)).map((t) => ({ ...t, audience: t.audience ?? null })));
    if (layout === 'gender') return splitByGender(moving, { girls: girlsClanId || null, boys: boysClanId || null, unstated });
    return null;
  }, [layout, moving, receivable, spreadIds, girlsClanId, boysClanId, unstated]);
  const groups = allocation ? [...allocation.groups].filter(([, ms]) => ms.length > 0) : [];
  const over = allocation ? overfilled(allocation.groups, receivable) : new Map<string, number>();
  const clanName = (id: string) => preview?.targets.find((t) => t.id === id)?.name || 'a clan';
  const several = layout !== 'one';
  const ready = several
    ? moving.length > 0 && groups.length > 0 && !allocation?.unplaced.length
    : moving.length > 0 && (mode === 'existing' ? !!target?.canReceive : !!newName.trim());
  const notReady = !moving.length ? 'Tick at least one mentee'
    : layout === 'spread' ? (!spreadIds.length ? 'Pick the clans to spread them over' : `${plural(allocation?.unplaced.length ?? 0, 'mentee')} fit none of these clans (full, or a girls' or boys' clan): add another`)
      : layout === 'gender' ? 'Pick a clan for each side'
        : mode === 'new' ? 'Name the new clan' : 'Pick a clan that can take them';
  // Chosen clans stay listed whatever the filters say, so they can be unticked.
  const spreadShown = useMemo(() => {
    const out = filterClans(receivable, targetFilters);
    return [...receivable.filter((t) => spreadIds.includes(t.id) && !out.includes(t)), ...out];
  }, [receivable, targetFilters, spreadIds]);
  const allSpreadShown = spreadShown.length > 0 && spreadShown.every((t) => spreadIds.includes(t.id));
  const toggleSpreadShown = () => setSpreadIds((ids) => (allSpreadShown
    ? ids.filter((id) => !spreadShown.some((t) => t.id === id))
    : Array.from(new Set([...ids, ...spreadShown.map((t) => t.id)]))));
  const toggleSpread = (id: string) => setSpreadIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const toggleSource = (id: string) => setFromIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const changeProgram = (id: string) => { setProgramId(id); setFromIds([]); setToClanId(null); };

  const reset = () => {
    setMoveIds([]); setLayout('one'); setSpreadIds([]); setFromIds([]); setPlanning(false); setWhoFolded(true); setToClanId(null); setLeftBehind(new Set());
    setNewName(''); setNewLead(''); setNewAudience(null); setMode('existing');
  };

  // Unedited = null, so the server sends its standard reason.
  const emailReason = message === null ? null : message.trim() || null;

  const startSeveral = async () => {
    if (!preview || !ready) return;
    const ok = await confirm({
      title: `Move ${plural(moving.length, 'mentee')} into ${plural(groups.length, 'clan')}?`,
      description: `${groups.map(([id, ms]) => `${clanName(id)}: ${ms.length}`).join(' · ')}. Their work comes with them and they leave ${liveSources.map((s) => s.name).join(', ') || 'their old clans'}. This is not undone from here.`,
      confirmLabel: `Move ${plural(moving.length, 'mentee')}`,
    });
    if (!ok) return;
    setStarting(true);
    const started: string[] = [];
    const failed: string[] = [];
    // One run per clan, each with only its own mentees.
    for (const [toId, ms] of groups) {
      try {
        const result = await clanMoveApi.start({
          fromClanIds: fromIds, toClanId: toId, newClan: null, menteeIds: ms.map((m) => m.id), withMentors, message: emailReason,
        });
        started.push(result.id);
      } catch (error) {
        failed.push(`${clanName(toId)}: ${extractApiErrorMessage(error) || 'could not start'}`);
      }
    }
    setStarting(false);
    if (failed.length) toast.error(`Not started — ${failed.join('; ')}`, { duration: 10000 });
    if (started.length) { setMoveIds(started); invalidate(qk.handoverPool.clanMoves); }
  };

  const start = async () => {
    if (several) return startSeveral();
    if (!preview || !ready) return;
    const ok = await confirm({
      title: `Move ${plural(moving.length, 'mentee')} into ${targetName}?`,
      description: `Their work comes with them and they leave ${liveSources.map((s) => s.name).join(', ') || 'their old clans'}. This is not undone from here.`,
      confirmLabel: `Move ${plural(moving.length, 'mentee')}`,
    });
    if (!ok) return;
    setStarting(true);
    try {
      const everyone = moving.length === preview.mentees.length;
      const result = await clanMoveApi.start({
        fromClanIds: fromIds,
        toClanId: mode === 'existing' ? toClanId : null,
        newClan: mode === 'new'
          ? { name: newName.trim(), leadMentorId: newLead || null, tags: setAudienceTags([], newAudience) }
          : null,
        menteeIds: everyone ? null : moving.map((m) => m.id),
        withMentors,
        message: emailReason,
      });
      setMoveIds([result.id]);
      invalidate(qk.handoverPool.clanMoves);
    } catch (error) {
      toast.error(extractApiErrorMessage(error) || 'Could not start the move');
    } finally {
      setStarting(false);
    }
  };

  if (optionsLoading && !options) {
    return <div className="h-40 animate-pulse rounded-3xl border border-border bg-muted/40" />;
  }

  if (moveIds.length) return <MoveRuns ids={moveIds} onDone={reset} />;

  const hasGroup = !!preview && preview.mentees.length > 0;
  const moveButton = (wide: boolean) => (
    <button
      type="button"
      onClick={start}
      disabled={!ready || starting}
      className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 ${wide ? 'w-full' : ''}`}
    >
      {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Users2 className="h-4 w-4" aria-hidden />}
      Move {plural(moving.length, 'mentee')}
    </button>
  );

  return (
    <div className="space-y-4">
      <Step
        n={1}
        title="Which clans are you moving?"
        hint="Pick one or more clans of the same programme. Everyone in them moves unless you leave someone out in the next step."
        done={fromIds.length > 0}
      >
        {(options?.programs?.length ?? 0) > 1 && (
          <div className="mb-3">
            <SelectMenu
              value={programId}
              onChange={changeProgram}
              options={(options?.programs ?? []).map((p) => ({ value: p.id, label: p.name, meta: p.closed ? 'Closed' : undefined }))}
              ariaLabel="Programme"
              className="w-full sm:w-auto sm:min-w-[16rem]"
            />
          </div>
        )}
        <div className="mb-3">
          <ClanFilterBar
            clans={programClans}
            value={sourceFilters}
            onChange={setSourceFilters}
            facets={['kind', 'audience', 'level', 'state']}
            trailing={shownWithPeople.length > 0 ? (
              <button type="button" onClick={toggleAllShown} className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">
                {allShownPicked ? 'Unselect' : 'Select'} all {plural(shownWithPeople.length, 'clan')} shown
              </button>
            ) : null}
          />
        </div>
        {!sources.length ? (
          <p className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            No clan matches.{' '}
            <button type="button" onClick={() => setSourceFilters(NO_FILTERS)} className="font-medium text-brand-700 hover:underline dark:text-brand-300">Clear the filters</button>
          </p>
        ) : (
          <div className="grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="group" aria-label="Clans to move">
            {sources.map((c) => {
              const on = fromIds.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggleSource(c.id)}
                  className={`relative rounded-xl text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${on ? 'ring-2 ring-brand-500' : ''}`}
                >
                  <ClanCard
                    clan={c}
                    selected={on}
                    note={c.frozen ? 'Finished programme — copied from, left as it is' : null}
                    badges={on ? <span className="inline-flex items-center gap-1 rounded-full bg-brand-600 px-2 py-0.5 text-[11px] font-medium text-white"><Check className="h-3 w-3" aria-hidden />Moving</span> : null}
                  />
                </button>
              );
            })}
          </div>
        )}
        {fromIds.length > 0 && (
          <div className="sticky bottom-3 z-10 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-card/95 px-4 py-3 shadow-lg backdrop-blur dark:border-brand-500/30">
            <span className="text-sm text-muted-foreground">
              <span className="font-semibold text-foreground">{plural(fromIds.length, 'clan')}</span> picked
              <button type="button" onClick={() => setFromIds([])} className="ml-3 text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">Clear</button>
            </span>
            <button
              type="button"
              onClick={() => setPlanning(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
            >
              Next: who moves and where <ArrowRight className="h-4 w-4" aria-hidden />
            </button>
          </div>
        )}
      </Step>

      <MoveHistory moves={history ?? []} onOpen={(id) => setMoveIds([id])} />

      <Drawer
        open={planning && fromIds.length > 0}
        onClose={() => setPlanning(false)}
        width="2xl"
        title={`Move ${plural(fromIds.length, 'clan')}`}
        subtitle={(options?.clans ?? []).filter((c) => fromIds.includes(c.id)).map((c) => c.name).join(' + ')}
        footer={(
          <div className="flex w-full flex-wrap items-center gap-3">
            <button type="button" onClick={() => setPlanning(false)} className="rounded-xl border border-border px-4 py-2.5 text-sm font-medium text-foreground hover:bg-muted">
              Back to clans
            </button>
            {!ready && hasGroup && (
              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden /><span className="truncate">{notReady}</span>
              </span>
            )}
            <span className="ml-auto">{moveButton(false)}</span>
          </div>
        )}
      >
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-4">
      {fromIds.length > 0 && (
        <Step
          n={2}
          title="Who moves"
          hint="Everyone is ticked. Untick anybody who should stay where they are."
          done={!!preview && moving.length > 0}
          folded={whoFolded && !!preview && preview.mentees.length > 0}
          onToggle={preview && preview.mentees.length > 0 ? () => setWhoFolded((v) => !v) : undefined}
          summary={preview ? `${moving.length} of ${preview.mentees.length} moving · Girls ${moving.filter((m) => m.gender === 'female').length} · Boys ${moving.filter((m) => m.gender === 'male').length}${withMentors && preview.mentors.length ? ` · ${plural(preview.mentors.length, 'mentor')} come as co-mentors` : ''}` : undefined}
        >
          {previewLoading || !preview ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Reading these clans…</div>
          ) : !preview.mentees.length ? (
            <p className="text-sm text-muted-foreground">These clans have nobody in them to move.</p>
          ) : (
            <WhoMoves
              mentees={preview.mentees}
              leftBehind={leftBehind}
              setLeftBehind={setLeftBehind}
              group={preview.group}
              mentors={preview.mentors}
              withMentors={withMentors}
              setWithMentors={setWithMentors}
            />
          )}
        </Step>
      )}

      {preview && preview.mentees.length > 0 && (
        <Step
          n={3}
          title="Move them into"
          hint="Keep them together, share them out over several clans, or send girls and boys to their own clans."
          done={ready}
        >
          <div className="mb-5 grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="How to place them">
            {([
              ['one', 'All into one clan', 'Keep the group together', Merge],
              ['spread', 'Spread over clans', 'Share them out evenly', Shuffle],
              ['gender', 'Girls and boys apart', 'A clan for each', Split],
            ] as const).map(([key, label, sub, Icon]) => {
              const on = layout === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setLayout(key)}
                  className={`flex items-center gap-3 rounded-2xl border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${on ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10' : 'border-border hover:border-brand-300 hover:bg-muted/40'}`}
                >
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${on ? 'bg-brand-600 text-white' : 'bg-muted text-muted-foreground'}`}>
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-foreground">{label}</span>
                    <span className="block text-xs text-muted-foreground">{sub}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {layout === 'spread' && (
            <div>
              <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <span>Tick the clans to spread them over. Each mentee goes to whichever fitting clan is then smallest. Girls and boys are shared out evenly, a girls&apos; or boys&apos; clan only gets them, and no clan goes past its room.</span>
                {receivable.length > 1 && receivable.length <= 4 && (
                  <button type="button" onClick={toggleSpreadShown} className="font-medium text-brand-700 hover:underline dark:text-brand-300">
                    {allSpreadShown ? 'Unselect all' : `Select all ${receivable.length}`}
                  </button>
                )}
              </div>
              {receivable.length > 4 && (
                <div className="mb-3">
                  <ClanFilterBar
                    clans={receivable}
                    value={targetFilters}
                    onChange={setTargetFilters}
                    facets={['kind', 'audience', 'level']}
                    trailing={spreadShown.length > 0 ? (
                      <button type="button" onClick={toggleSpreadShown} className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">
                        {allSpreadShown ? 'Unselect' : 'Select'} all {plural(spreadShown.length, 'clan')} shown
                      </button>
                    ) : null}
                  />
                </div>
              )}
              {!receivable.length ? (
                <p className="text-sm text-muted-foreground">No clan in this programme can take them.</p>
              ) : !spreadShown.length ? (
                <p className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  No clan matches.{' '}
                  <button type="button" onClick={() => setTargetFilters(NO_FILTERS)} className="font-medium text-brand-700 hover:underline dark:text-brand-300">Clear the filters</button>
                </p>
              ) : (
                <div className="grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="group" aria-label="Clans to spread them over">
                  {spreadShown.map((c) => {
                    const on = spreadIds.includes(c.id);
                    const n = allocation?.groups.get(c.id)?.length ?? 0;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => toggleSpread(c.id)}
                        className={`relative rounded-xl text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${on ? 'ring-2 ring-brand-500' : ''}`}
                      >
                        <ClanCard
                          clan={c}
                          selected={on}
                          planned={on ? n : 0}
                          badges={on ? <span className="inline-flex items-center gap-1 rounded-full bg-brand-600 px-2 py-0.5 text-[11px] font-medium text-white"><Check className="h-3 w-3" aria-hidden />{n} going here</span> : null}
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {layout === 'gender' && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {([
                  ['girls', 'Girls go to', girlsClanId, setGirlsClanId, preview.mentees.filter((m) => m.gender === 'female' && !leftBehind.has(m.id)).length],
                  ['boys', 'Boys go to', boysClanId, setBoysClanId, preview.mentees.filter((m) => m.gender === 'male' && !leftBehind.has(m.id)).length],
                ] as const).map(([key, label, value, set, count]) => (
                  <div key={key} className="block text-sm">
                    <span className="mb-1 block font-medium text-foreground">{label} <span className="font-normal text-muted-foreground">({count})</span></span>
                    <SelectMenu
                      value={value}
                      onChange={set}
                      placeholder="Pick a clan"
                      ariaLabel={label}
                      options={receivable.map((t) => ({
                        value: t.id,
                        label: t.name,
                        description: `${audienceLabel(t.audience)} · ${t.seated} in it${t.room != null ? ` · ${t.room} places left` : ''}`,
                      }))}
                    />
                  </div>
                ))}
              </div>
              {moving.some((m) => !m.gender) && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">{plural(moving.filter((m) => !m.gender).length, 'mentee has', 'mentees have')} no gender recorded. They go with the</span>
                  {(['girls', 'boys'] as const).map((side) => (
                    <button
                      key={side}
                      type="button"
                      onClick={() => setUnstated(side)}
                      aria-pressed={unstated === side}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${unstated === side ? 'border-brand-600 bg-brand-600 text-white' : 'border-border text-muted-foreground hover:bg-muted'}`}
                    >
                      {side === 'girls' ? 'Girls' : 'Boys'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {layout === 'one' && options?.canCreateClan && (
            <div className="mb-3 inline-flex rounded-lg bg-muted p-0.5 text-xs" role="tablist" aria-label="Where to">
              {([['existing', 'An existing clan'], ['new', 'A new clan']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={mode === key}
                  onClick={() => setMode(key)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${mode === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {key === 'new' && <Plus className="h-3.5 w-3.5" aria-hidden />}{label}
                </button>
              ))}
            </div>
          )}

          {layout !== 'one' ? null : mode === 'existing' ? (
            <ClanBoard
              clans={preview.targets}
              suggestedId={preview.suggestedClanId}
              value={toClanId}
              onChange={(c) => setToClanId(c.id)}
              planned={toClanId ? { [toClanId]: moving.length } : {}}
              disabledReason={(c) => (c.canReceive ? null : c.receiveProblem)}
              title={`${plural(preview.targets.length, 'clan')} in this programme`}
              description={preview.suggestedClanId
                ? <>Suggested: <span className="font-medium text-foreground">{preview.targets.find((t) => t.id === preview.suggestedClanId)?.name}</span> — {preview.suggestedReason}</>
                : preview.suggestedReason || 'Nothing fits the whole group — pick one by hand, or create a clan.'}
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-foreground">Clan name</span>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Female's clan"
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
                />
                <span className="mt-1 block text-xs text-muted-foreground">Made as a standing clan of this programme.</span>
              </label>
              <div className="block text-sm">
                <span className="mb-1 block font-medium text-foreground">Lead mentor</span>
                <SelectMenu
                  value={newLead}
                  onChange={setNewLead}
                  options={personOptions(options?.mentors ?? [], { empty: 'Choose later' })}
                  placeholder="Choose later"
                  ariaLabel="Lead mentor"
                />
              </div>
              <div className="sm:col-span-2">
                <ClanAudienceField value={newAudience} onChange={setNewAudience} />
              </div>
            </div>
          )}
        </Step>
      )}

          </div>
    <aside className="lg:sticky lg:top-0" aria-label="Your move">
      <div className="rounded-3xl border border-border bg-card p-5 shadow-sm">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Your move</h2>
        {!hasGroup || !preview ? (
          <ol className="mt-4 space-y-3 text-sm">
            {[
              ['Pick the clans to move', fromIds.length > 0],
              ['Choose who moves', false],
              ['Choose where they go', false],
            ].map(([label, done], i) => (
              <li key={label as string} className="flex items-center gap-2.5">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${done ? 'bg-brand-600 text-white' : 'bg-muted text-muted-foreground'}`}>
                  {done ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}
                </span>
                <span className={done ? 'text-foreground' : 'text-muted-foreground'}>{label}</span>
              </li>
            ))}
            {fromIds.length > 0 && previewLoading && (
              <li className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Reading these clans…</li>
            )}
          </ol>
        ) : (
          <>
            <div className="mt-4 space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">From</p>
              <div className="flex flex-wrap gap-1.5">
                {preview.sources.map((src) => (
                  <span key={src.id} className="max-w-full truncate rounded-lg bg-muted px-2 py-1 text-xs font-medium text-foreground">{src.name}</span>
                ))}
              </div>
            </div>
            <div className="my-2 flex justify-center"><ArrowDown className="h-4 w-4 text-brand-600" aria-hidden /></div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Into</p>
              {several ? (
                groups.length ? (
                  <ul className="space-y-1.5">
                    {groups.map(([id, ms]) => {
                      const girls = ms.filter((m) => m.gender === 'female').length;
                      const boys = ms.filter((m) => m.gender === 'male').length;
                      const extra = over.get(id);
                      return (
                        <li key={id} className={`rounded-xl border px-3 py-2 ${extra ? 'border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-950/30' : 'border-border'}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">{clanName(id)}</span>
                            <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">{ms.length}</span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            Girls {girls} · Boys {boys}{ms.length - girls - boys ? ` · ${ms.length - girls - boys} not stated` : ''}
                            {extra ? <span className="font-medium text-amber-700 dark:text-amber-300"> · {extra} over its room</span> : null}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">Pick the clans in step 3</p>
              ) : (
                <p className="truncate rounded-lg bg-brand-50 px-2 py-1 text-sm font-medium text-brand-800 dark:bg-brand-500/15 dark:text-brand-200">{targetName}</p>
              )}
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-2">
              {[
                ['Moving', moving.length],
                ['Staying', leftBehind.size],
                ['Finished tasks', doneTasks],
                ['Unfinished', openTasks],
              ].map(([label, value]) => (
                <div key={label as string} className="rounded-xl bg-muted/50 px-3 py-2">
                  <dt className="text-[11px] text-muted-foreground">{label}</dt>
                  <dd className="text-base font-semibold tabular-nums text-foreground">{value}</dd>
                </div>
              ))}
            </dl>

            <details className="group mt-3 text-xs text-muted-foreground">
              <summary className="flex cursor-pointer list-none items-center gap-1 font-medium text-foreground">
                <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden />What happens
              </summary>
              <ul className="mt-2 space-y-1.5 pl-1">
                <li>Their work comes with them: submissions, attachments, feedback, roadmap progress and daily log.</li>
                {liveSources.length > 0 && <li>They leave {liveSources.map((x) => x.name).join(', ')}. Unfinished work there is closed so nobody reviews it twice; finished work stays on that clan&apos;s record.</li>}
                {withMentors && preview.mentors.length > 0 && <li>{preview.mentors.map((m) => m.name).join(', ')} join{preview.mentors.length === 1 ? 's' : ''} {several ? `each of those ${plural(groups.length, 'clan')}` : targetName} as co-mentor{preview.mentors.length === 1 ? '' : 's'}, so their mentees&apos; work stays in their review queue.</li>}
              </ul>
            </details>

            <label className="mt-4 block text-xs">
              <span className="flex items-center gap-1.5 font-medium text-foreground">Why, in the email they get</span>
              <span className="mt-0.5 block text-muted-foreground">
                Each mentee who moves is emailed where they went, this reason, that their work came with them, and the new clan&apos;s WhatsApp group when it has one.
              </span>
              <textarea
                value={message ?? options?.defaultMessage ?? ''}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                maxLength={1000}
                className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
              />
            </label>

          </>
        )}
      </div>
    </aside>
        </div>
      </Drawer>
    </div>
  );
}

function WhoMoves({ mentees, leftBehind, setLeftBehind, group, mentors, withMentors, setWithMentors }: {
  mentees: MovingMentee[];
  leftBehind: Set<string>;
  setLeftBehind: (s: Set<string>) => void;
  group: { size: number; female: number; male: number; unknown: number };
  mentors: { id: string; name: string; avatarUrl: string | null; role: string }[];
  withMentors: boolean;
  setWithMentors: (v: boolean) => void;
}) {
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(mentees.length <= 12);
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? mentees.filter((m) => `${m.name} ${m.email || ''}`.toLowerCase().includes(needle)) : mentees;
  }, [mentees, filter]);
  const toggle = (id: string) => {
    const next = new Set(leftBehind);
    if (next.has(id)) next.delete(id); else next.add(id);
    setLeftBehind(next);
  };
  const moving = mentees.length - leftBehind.size;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span><span className="font-semibold text-foreground tabular-nums">{moving}</span> of {mentees.length} moving</span>
        <span>Girls {group.female} · Boys {group.male}{group.unknown ? ` · ${group.unknown} not stated` : ''}</span>
      </div>

      <div className="rounded-2xl border border-border">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium text-foreground">
          <span>Mentees</span>
          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
        {open && (
          <div className="border-t border-border p-3">
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find a mentee"
                className="min-w-[10rem] flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
              />
              <button type="button" onClick={() => setLeftBehind(new Set())} className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">Tick all</button>
              <button type="button" onClick={() => setLeftBehind(new Set(mentees.map((m) => m.id)))} className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">Untick all</button>
            </div>
            <ul className="grid max-h-80 gap-1 overflow-y-auto sm:grid-cols-2">
              {shown.map((m) => {
                const on = !leftBehind.has(m.id);
                return (
                  <li key={m.id}>
                    <label className={`flex cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 ${on ? 'hover:bg-muted/50' : 'opacity-60 hover:opacity-80'}`}>
                      <input type="checkbox" checked={on} onChange={() => toggle(m.id)} className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
                      <Person
                        person={{ id: m.id, name: m.name, email: m.email, avatarUrl: m.avatarUrl }}
                        secondary={`${m.done} done · ${m.open} open`}
                        meta={m.paused
                          ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">Paused</span>
                          : m.clanIds.length > 1
                            ? <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">In {m.clanIds.length} of these</span>
                            : null}
                        className="flex-1"
                      />
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {mentors.length > 0 && (
        <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-border p-4">
          <input type="checkbox" checked={withMentors} onChange={(e) => setWithMentors(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />Bring their mentors as co-mentors
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              Recommended. Their mentees&apos; work stays in their review queue. Turn off and it all goes to the new clan&apos;s lead.
            </span>
            <span className="mt-2 flex flex-wrap gap-3">
              {mentors.map((m) => (
                <Person key={m.id} person={{ id: m.id, name: m.name, avatarUrl: m.avatarUrl }} size="xs" secondary={m.role === 'lead_mentor' ? 'Lead mentor' : 'Co-mentor'} />
              ))}
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

/** Every run a move started — one per destination clan — and a way on once they have all finished. */
function MoveRuns({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const [settled, setSettled] = useState<Set<string>>(new Set());
  const onSettled = useCallback((id: string) => setSettled((s) => (s.has(id) ? s : new Set(s).add(id))), []);
  return (
    <div className="space-y-4">
      {ids.map((id) => <MoveRun key={id} id={id} onSettled={onSettled} />)}
      {settled.size >= ids.length && (
        <div className="flex justify-end">
          <button type="button" onClick={onDone} className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
            Move more clans
          </button>
        </div>
      )}
    </div>
  );
}

function MoveRun({ id, onSettled }: { id: string; onSettled: (id: string) => void }) {
  const invalidate = useInvalidate();
  const { data: move } = useApiQuery<ClanMove>({
    queryKey: qk.handoverPool.clanMove(id),
    queryFn: () => clanMoveApi.get(id),
    refetchInterval: (d) => (d?.status === 'running' || !d ? 1500 : false),
  });
  const finished = !!move && move.status !== 'running';
  useEffect(() => {
    if (!finished) return;
    invalidate(qk.handoverPool.all);
    onSettled(id);
  }, [finished, id, invalidate, onSettled]);
  return <MoveProgress move={move ?? null} />;
}

function MoveProgress({ move }: { move: ClanMove | null }) {
  const done = move?.progress?.done ?? 0;
  const total = move?.progress?.total ?? 0;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const running = !move || move.status === 'running';
  const t = move?.totals;

  return (
    <section className="rounded-3xl border border-border bg-card p-6">
      <div className="flex items-start gap-3">
        {running ? <Loader2 className="mt-0.5 h-5 w-5 animate-spin text-brand-600" aria-hidden />
          : move?.status === 'done' ? <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-600" aria-hidden />
            : <XCircle className="mt-0.5 h-5 w-5 text-rose-600" aria-hidden />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground">
            {running ? 'Moving…' : move?.status === 'done' ? 'Moved' : move?.status === 'interrupted' ? 'Interrupted' : 'The move stopped'}
            {move?.toClan ? <> into <span className="text-brand-700 dark:text-brand-300">{move.toClan.name}</span></> : null}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {running
              ? 'Each mentee moves on their own, so nobody is half-moved. You can leave this page — it carries on.'
              : move?.error || 'Everything came across.'}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-brand-600 transition-all" style={{ width: `${running ? pct : 100}%` }} />
        </div>
        <p className="mt-1 text-xs tabular-nums text-muted-foreground">{done} of {total || '…'} mentees</p>
      </div>

      {t && (
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Mentees moved', t.moved], ['Tasks', t.tasks], ['Submissions', t.submissions], ['Attachments', t.files],
            ['Feedback', t.feedback], ['Roadmaps', t.roadmaps], ['Daily-log days', t.logs], ['Old tasks closed', t.retired],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-2xl bg-muted/40 p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {t && t.mentorsAdded.length > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">Joined as co-mentors: {t.mentorsAdded.join(', ')}</p>
      )}
      {t && t.leftBehind > 0 && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {plural(t.leftBehind, 'quiz, interview or course task')} stayed in the old clan — those keep their attempts where they were taken.
        </p>
      )}
      {!!move?.failures?.length && (
        <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="mb-1 font-semibold">{plural(move.failures.length, 'mentee')} could not be moved — they are still in their old clan:</p>
          <ul className="space-y-0.5">{move.failures.map((f) => <li key={f.name}>{f.name}: {f.error}</li>)}</ul>
        </div>
      )}

    </section>
  );
}

function MoveHistory({ moves, onOpen }: { moves: ClanMove[]; onOpen: (id: string) => void }) {
  if (!moves.length) return null;
  const tone: Record<ClanMove['status'], string> = {
    running: 'bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-300',
    done: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    failed: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300',
    interrupted: 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  };
  return (
    <section>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">Recent moves</h2>
      <ul className="divide-y divide-border rounded-3xl border border-border bg-card">
        {moves.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => onOpen(m.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-left hover:bg-muted/40">
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                {m.fromClans.map((c) => c.name).join(' + ')}
                <ArrowRight className="mx-1.5 inline h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                {m.toClan?.name || '—'}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {m.totals ? `${plural(m.totals.moved, 'mentee')}` : `${m.progress?.done ?? 0}/${m.progress?.total ?? 0}`}
                {m.startedBy ? ` · ${m.startedBy.name}` : ''} · {new Date(m.createdAt).toLocaleDateString()}
              </span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${tone[m.status]}`}>{m.status}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default MoveClans;
