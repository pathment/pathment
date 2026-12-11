'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowRight, Check, CheckCircle2, ChevronDown, Loader2, Plus, Search, ShieldCheck, TriangleAlert, Users2, XCircle,
} from 'lucide-react';
import { qk, useApiQuery, STALE, useInvalidate } from '@/lib/query';
import {
  clanMoveApi, type ClanMove, type MovableClan, type MovingMentee,
} from '@/lib/services/handover-pool-api';
import { ClanCard } from '@/components/shared/clan-suggest/ClanCard';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { ClanAudienceField } from '@/components/shared/clan-suggest/ClanAudienceField';
import { Person, personOptions } from '@/components/shared/Person';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { setAudienceTags, type Audience } from '@/lib/clans/suggest';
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

type KindFilter = 'all' | 'cohort' | 'standing';
type StatusFilter = 'all' | 'active' | 'inactive' | 'finished';
const KIND_FILTERS: [KindFilter, string][] = [['all', 'All types'], ['cohort', 'Cohort'], ['standing', 'Standing']];
const STATUS_FILTERS: [StatusFilter, string][] = [['all', 'Any status'], ['active', 'Active'], ['inactive', 'Paused or ended'], ['finished', 'Finished programme']];

/** Where a clan sits for the status filter: finished (frozen) wins, then not running, else active. */
const statusOf = (c: MovableClan): Exclude<StatusFilter, 'all'> => (c.frozen ? 'finished' : c.inactive ? 'inactive' : 'active');

function FilterChips<T extends string>({ label, value, onChange, options, counts }: {
  label: string; value: T; onChange: (v: T) => void; options: [T, string][]; counts: Record<string, number>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${value === key ? 'border-brand-600 bg-brand-600 text-white' : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'}`}
        >
          {text}<span className={`ml-1 tabular-nums ${value === key ? 'text-white/80' : 'text-muted-foreground/70'}`}>{counts[key] ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

function Step({ n, title, hint, children, done = false }: {
  n: number; title: string; hint?: string; children: React.ReactNode; done?: boolean;
}) {
  return (
    <section className="rounded-3xl border border-border bg-card p-5">
      <header className="mb-4 flex items-start gap-3">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? 'bg-brand-600 text-white' : 'bg-muted text-muted-foreground'}`}>
          {done ? <Check className="h-4 w-4" aria-hidden /> : n}
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-foreground">{title}</span>
          {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
        </span>
      </header>
      {children}
    </section>
  );
}

export function MoveClans() {
  const invalidate = useInvalidate();
  const confirm = useConfirm();

  const [programId, setProgramId] = useState('');
  const [fromIds, setFromIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [leftBehind, setLeftBehind] = useState<Set<string>>(new Set());
  const [withMentors, setWithMentors] = useState(true);
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [toClanId, setToClanId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newLead, setNewLead] = useState('');
  const [newAudience, setNewAudience] = useState<Audience>(null);
  const [starting, setStarting] = useState(false);
  const [moveId, setMoveId] = useState<string | null>(null);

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
  }, [preview]);

  const { data: move } = useApiQuery<ClanMove>({
    queryKey: qk.handoverPool.clanMove(moveId || ''),
    queryFn: () => clanMoveApi.get(moveId!),
    enabled: !!moveId,
    refetchInterval: (d) => (d?.status === 'running' || !d ? 1500 : false),
  });

  const { data: history } = useApiQuery({
    queryKey: qk.handoverPool.clanMoves,
    queryFn: () => clanMoveApi.list(),
    staleTime: STALE.short,
  });

  useEffect(() => {
    if (move && move.status !== 'running') invalidate(qk.handoverPool.all);
  }, [move, invalidate]);

  // This programme's clans, before the type and status filters: the chips count from it.
  const programClans = useMemo(
    () => (options?.clans ?? []).filter((c) => !programId || c.programId === programId),
    [options, programId],
  );
  const kindCounts = useMemo(() => {
    const n: Record<string, number> = { all: 0, cohort: 0, standing: 0 };
    for (const c of programClans) {
      if (statusFilter !== 'all' && statusOf(c) !== statusFilter) continue;
      n.all += 1; n[c.kind === 'standing' ? 'standing' : 'cohort'] += 1;
    }
    return n;
  }, [programClans, statusFilter]);
  const statusCounts = useMemo(() => {
    const n: Record<string, number> = { all: 0, active: 0, inactive: 0, finished: 0 };
    for (const c of programClans) {
      if (kindFilter !== 'all' && (c.kind === 'standing' ? 'standing' : 'cohort') !== kindFilter) continue;
      n.all += 1; n[statusOf(c)] += 1;
    }
    return n;
  }, [programClans, kindFilter]);

  const sources = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return programClans
      .filter((c) => kindFilter === 'all' || (c.kind === 'standing' ? 'standing' : 'cohort') === kindFilter)
      .filter((c) => statusFilter === 'all' || statusOf(c) === statusFilter)
      .filter((c) => !needle || `${c.name} ${c.lead?.name || ''}`.toLowerCase().includes(needle))
      // Clans with people first; empty clans are rarely what anyone means to move.
      .sort((a, b) => Number(b.seated > 0) - Number(a.seated > 0) || a.name.localeCompare(b.name));
  }, [programClans, kindFilter, statusFilter, search]);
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
  const ready = moving.length > 0 && (mode === 'existing' ? !!target?.canReceive : !!newName.trim());

  const toggleSource = (id: string) => setFromIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const changeProgram = (id: string) => { setProgramId(id); setFromIds([]); setToClanId(null); };

  const reset = () => {
    setMoveId(null); setFromIds([]); setToClanId(null); setLeftBehind(new Set());
    setNewName(''); setNewLead(''); setNewAudience(null); setMode('existing');
  };

  const start = async () => {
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
      });
      setMoveId(result.id);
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

  if (moveId) return <MoveProgress move={move ?? null} onDone={reset} />;

  return (
    <div className="space-y-4">
      <Step
        n={1}
        title="Which clans are you moving?"
        hint="Pick one or more clans of the same programme. Everyone in them moves unless you leave someone out in the next step."
        done={fromIds.length > 0}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {(options?.programs?.length ?? 0) > 1 && (
            <SelectMenu
              value={programId}
              onChange={changeProgram}
              options={(options?.programs ?? []).map((p) => ({ value: p.id, label: p.name, meta: p.closed ? 'Closed' : undefined }))}
              ariaLabel="Programme"
              className="min-w-[14rem]"
            />
          )}
          <label className="relative min-w-[12rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find a clan or its mentor"
              className="w-full rounded-xl border border-border bg-background py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
            />
          </label>
          {fromIds.length > 0 && (
            <button type="button" onClick={() => setFromIds([])} className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">
              Clear {plural(fromIds.length, 'clan')}
            </button>
          )}
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <FilterChips label="Clan type" value={kindFilter} onChange={setKindFilter} options={KIND_FILTERS} counts={kindCounts} />
          <FilterChips label="Clan status" value={statusFilter} onChange={setStatusFilter} options={STATUS_FILTERS} counts={statusCounts} />
          {shownWithPeople.length > 0 && (
            <button type="button" onClick={toggleAllShown} className="ml-auto text-xs font-medium text-brand-700 hover:underline dark:text-brand-300">
              {allShownPicked ? 'Unselect' : 'Select'} all {plural(shownWithPeople.length, 'clan')} shown
            </button>
          )}
        </div>
        {!sources.length ? (
          <p className="text-sm text-muted-foreground">No clans match.</p>
        ) : (
          <div className="grid max-h-[28rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2" role="group" aria-label="Clans to move">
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
      </Step>

      {fromIds.length > 0 && (
        <Step
          n={2}
          title="Who moves"
          hint="Everyone is ticked. Untick anybody who should stay where they are."
          done={!!preview && moving.length > 0}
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
          hint="The suggestion follows the same rules as every placement: who the clan is for, room for the whole group, mentors who hold reviews, the lightest load."
          done={mode === 'existing' ? !!target?.canReceive : !!newName.trim()}
        >
          {options?.canCreateClan && (
            <div className="mb-3 inline-flex rounded-xl border border-border p-1 text-sm" role="tablist" aria-label="Where to">
              {([['existing', 'An existing clan'], ['new', 'A new clan']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={mode === key}
                  onClick={() => setMode(key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium ${mode === key ? 'bg-brand-600 text-white' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {key === 'new' && <Plus className="h-3.5 w-3.5" aria-hidden />}{label}
                </button>
              ))}
            </div>
          )}

          {mode === 'existing' ? (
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

      {preview && preview.mentees.length > 0 && (
        <section className="sticky bottom-4 z-10 rounded-3xl border border-brand-200 bg-card/95 p-5 shadow-lg backdrop-blur dark:border-brand-500/30">
          <p className="text-sm font-semibold text-foreground">
            {preview.sources.map((s) => s.name).join(' + ')}
            <ArrowRight className="mx-2 inline h-4 w-4 text-brand-600" aria-hidden />
            {targetName}
          </p>
          <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
            <li>• {plural(moving.length, 'mentee')} move{leftBehind.size ? `; ${leftBehind.size} stay${leftBehind.size === 1 ? 's' : ''} where they are` : ''}.</li>
            <li>• Their {plural(doneTasks, 'finished task')} and {plural(openTasks, 'unfinished task')} come with them, with submissions, attachments, feedback, roadmap progress and daily log.</li>
            {liveSources.length > 0 && <li>• They leave {liveSources.map((s) => s.name).join(', ')}; unfinished work there is closed so nobody reviews it twice. Finished work stays on that clan&apos;s record.</li>}
            {withMentors && preview.mentors.length > 0 && <li>• {preview.mentors.map((m) => m.name).join(', ')} join{preview.mentors.length === 1 ? 's' : ''} {targetName} as co-mentor{preview.mentors.length === 1 ? '' : 's'}, so their mentees&apos; work stays in their review queue.</li>}
          </ul>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            {!ready && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                <TriangleAlert className="h-4 w-4" aria-hidden />
                {!moving.length ? 'Tick at least one mentee' : mode === 'new' ? 'Name the new clan' : 'Pick a clan that can take them'}
              </span>
            )}
            <button
              type="button"
              onClick={start}
              disabled={!ready || starting}
              className="ml-auto inline-flex items-center gap-2 rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {starting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Users2 className="h-4 w-4" aria-hidden />}
              Move {plural(moving.length, 'mentee')}
            </button>
          </div>
        </section>
      )}

      <MoveHistory moves={history ?? []} onOpen={setMoveId} />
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

function MoveProgress({ move, onDone }: { move: ClanMove | null; onDone: () => void }) {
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

      {!running && (
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onDone} className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
            Move more clans
          </button>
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
