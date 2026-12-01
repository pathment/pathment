'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Info, Loader2, Plus, Trash2, Waypoints } from 'lucide-react';
import { useApiQuery } from '@/lib/query';
import { poolApi } from '@/lib/services/pool-api';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { DIFFICULTY_POINTS_FALLBACK, EmptyState, Spinner, field, label as labelCls, primaryBtn, pts } from '@/components/admin/pools/poolUi';

// What a step with no duration of its own gets at assign time
// (linearRoadmapService). Shown so the screen never implies "no deadline".
const DEFAULT_DAYS = 7;

/**
 * What each level is set to do.
 *
 * One rule per level, and a level without one gets nothing — no work, and no
 * email. That is the point of asking the question this way round. The round
 * this replaces aimed work at a list of levels and read an empty list as
 * "everyone", which is how three levels' courses went to every candidate at
 * once.
 *
 * Deadlines are not set here on purpose. Each step carries its own "due N days
 * after it is handed out", and candidates arrive one at a time, so a date
 * fixed when the round was written would give a late arrival less time than an
 * early one for the same piece of work.
 */
export function RoundLevelWork({ data, onChange, canAssign }: {
  data: RoundDetail; onChange: () => void; canAssign: boolean;
}) {
  const { round } = data;
  const options = useApiQuery({
    queryKey: ['pools', 'options', round.programId],
    queryFn: () => poolApi.options(round.programId),
    errorMessage: 'Could not load the roadmaps',
  });

  /**
   * Every level the round could set work for: the intake's, plus any already
   * named by a rule.
   *
   * Deduped by key AND by label. A rule written against a level's LABEL where
   * the intake stores a key — "Beg" against `beg` — used to come through as a
   * second level with the same name, so the screen showed "Beg" twice and an
   * admin had no way to tell which one they were filling in. When that
   * happens the intake's own level wins, because that is the one a candidate
   * is actually placed at.
   */
  const levels = useMemo(() => {
    const fromIntake = (round.cohort?.levels || []).map((l) => ({ key: l.key, label: l.label || l.key }));
    const takenKeys = new Set(fromIntake.map((l) => l.key));
    const takenLabels = new Set(fromIntake.map((l) => (l.label || l.key).trim().toLowerCase()));
    const extra = [...new Set(round.levelRules.map((r) => r.level))]
      .filter((key) => !takenKeys.has(key) && !takenLabels.has(key.trim().toLowerCase()))
      .map((key) => ({ key, label: key }));
    return [...fromIntake, ...extra];
  }, [round.cohort, round.levelRules]);

  const [chosen, setChosen] = useState<Record<string, string>>(
    () => Object.fromEntries(round.levelRules.map((r) => [r.level, r.roadmapId])),
  );
  const [saving, setSaving] = useState(false);

  const curve = { ...DIFFICULTY_POINTS_FALLBACK, ...(round.settings.scoringPolicy?.difficultyPoints || {}) };
  const roadmaps = options.data?.roadmaps || [];

  /** What a roadmap is worth here: every step's difficulty through this round's curve. */
  const worthOf = (roadmapId: string) => {
    const roadmap = roadmaps.find((r) => r.id === roadmapId);
    if (!roadmap) return null;
    const total = roadmap.steps.reduce(
      (sum, step) => sum + (curve[(step.difficulty || 'medium') as keyof typeof curve] ?? curve.medium), 0,
    );
    return { steps: roadmap.steps.length, points: total };
  };

  /*
   * How long each step gives somebody, counted from the day it reaches THEM.
   * Worth showing: the question people ask of a deadline here is "does a late
   * arrival get the same window as an early one", and the answer is yes —
   * but nothing on this screen said so in days.
   */
  const stepsOf = (roadmapId: string) => (roadmaps.find((r) => r.id === roadmapId)?.steps || []);
  const daysFor = (step: { dueOffsetDays?: number | null }) => (
    Number.isFinite(Number(step.dueOffsetDays)) && step.dueOffsetDays != null ? Number(step.dueOffsetDays) : DEFAULT_DAYS
  );

  const dirty = useMemo(() => {
    const before = Object.fromEntries(round.levelRules.map((r) => [r.level, r.roadmapId]));
    const keys = new Set([...Object.keys(before), ...Object.keys(chosen)]);
    return [...keys].some((k) => (before[k] || '') !== (chosen[k] || ''));
  }, [chosen, round.levelRules]);

  /** Reload the round AND the roadmap list: both changed when work was added. */
  const reload = () => { void options.refetch(); onChange(); };

  const removeStep = async (stepId: string, title: string) => {
    if (!window.confirm(`Remove "${title}"? It is taken back from anybody still carrying it. Work already handed in is kept.`)) return;
    try {
      const out = await roundApi.removeWork(round.id, stepId);
      toast.success(out.cancelled
        ? `Removed, and taken back from ${out.cancelled} candidate${out.cancelled === 1 ? '' : 's'}`
        : 'Removed');
      reload();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not remove it'));
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const rules = Object.entries(chosen)
        .filter(([, roadmapId]) => roadmapId)
        .map(([level, roadmapId]) => ({ level, roadmapId }));
      await roundApi.setLevelRules(round.id, rules);
      toast.success(rules.length
        ? 'Saved. People joining at these levels are given this work from the moment they join.'
        : 'Saved. No level has work set, so nobody is given anything.');
      onChange();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save the work'));
    } finally {
      setSaving(false);
    }
  };

  if (options.loading && !options.data) return <Spinner />;

  if (!levels.length) {
    return (
      <EmptyState
        title="This round has no levels"
        text={round.cohort
          ? `${round.cohort.name} asks no level question, so there is nothing to set work for. Add levels to the intake first.`
          : 'Work is set per level, and levels come from the intake. Attach one from Manage round.'}
      />
    );
  }

  return (
    <div className="space-y-4">
      <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-slate-600">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
        <span>
          Somebody who joins at a level is given that level&apos;s work, and nothing else, from the moment they
          join. The days below are counted from the day the work reaches <em>them</em>, so somebody who arrives on
          the last day gets the same window as somebody who arrived first. Change a step&apos;s days in the roadmap
          itself.
          A level left on <span className="font-medium">No work</span> gives its candidates nothing, and tells them nothing.
        </span>
      </p>

      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border">
        {levels.map((level) => {
          const roadmapId = chosen[level.key] || '';
          const worth = roadmapId ? worthOf(roadmapId) : null;
          return (
            <li key={level.key} className="p-4 sm:px-5">
              <label className={labelCls} htmlFor={`rule-${level.key}`}>{level.label}</label>
              <select
                id={`rule-${level.key}`}
                value={roadmapId}
                disabled={!canAssign}
                onChange={(e) => setChosen((prev) => ({ ...prev, [level.key]: e.target.value }))}
                className={field}
              >
                <option value="">No work — nobody at this level is given anything</option>
                {roadmaps.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}{r.published ? '' : ' (draft)'} · {r.stepCount} step{r.stepCount === 1 ? '' : 's'}</option>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {worth
                  ? <>{worth.steps} step{worth.steps === 1 ? '' : 's'}, worth {pts(worth.points)} in total.</>
                  : 'Nobody at this level is given anything, and nothing is sent to them.'}
              </p>
              {roadmapId && stepsOf(roadmapId).length > 0 && (
                <ul className="mt-2 divide-y divide-border rounded-lg bg-muted/50 px-3">
                  {stepsOf(roadmapId).map((step) => (
                    <li key={step.id} className="flex items-baseline justify-between gap-3 py-1.5 text-xs">
                      <span className="min-w-0 flex-1 truncate text-slate-600">{step.title}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {daysFor(step)} day{daysFor(step) === 1 ? '' : 's'}
                        {step.dueOffsetDays == null && <span className="text-slate-400"> (default)</span>}
                      </span>
                      {canAssign && (
                        <button
                          onClick={() => void removeStep(step.id, step.title)}
                          aria-label={`Remove ${step.title}`}
                          className="shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {canAssign && <AddWork roundId={round.id} level={level.key} onAdded={reload} />}
            </li>
          );
        })}
      </ul>

      {canAssign && (
        <div className="flex items-center justify-end gap-3">
          {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
          <button onClick={save} disabled={saving || !dirty} className={primaryBtn}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Waypoints className="h-4 w-4" />} Save the work
          </button>
        </div>
      )}
    </div>
  );
}


/**
 * Type a piece of work and aim it at this level.
 *
 * The list above only ever offered whole roadmaps somebody had already
 * authored elsewhere in the programme, so a round whose programme had none
 * showed an empty list and no way out of it. The round owns a roadmap per
 * level and this appends to it: everybody at the level gets the work now, and
 * anybody who joins at that level later gets it on the way in.
 */
function AddWork({ roundId, level, onAdded }: { roundId: string; level: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', difficulty: 'medium', dueOffsetDays: '7' });
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!form.title.trim()) { toast.error('Give the work a title'); return; }
    setBusy(true);
    try {
      const out = await roundApi.addWork(roundId, {
        level,
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        difficulty: form.difficulty,
        dueOffsetDays: form.dueOffsetDays ? Number(form.dueOffsetDays) : null,
      });
      toast.success(out.given
        ? `Added, and given to ${out.given} candidate${out.given === 1 ? '' : 's'} already at this level`
        : 'Added. Anybody who joins at this level is given it.');
      setForm({ title: '', description: '', difficulty: 'medium', dueOffsetDays: '7' });
      setOpen(false);
      onAdded();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not add the work'));
    } finally { setBusy(false); }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-brand-700 hover:text-brand-800"
      >
        <Plus className="h-3.5 w-3.5" /> Add a piece of work
      </button>
    );
  }

  return (
    <div className="mt-2 space-y-2 rounded-xl border border-border p-3">
      <input
        value={form.title}
        onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
        placeholder="What they have to do, e.g. Build a REST API"
        className={field}
      />
      <textarea
        value={form.description}
        onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
        rows={2}
        placeholder="The brief (optional)"
        className={field}
      />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-32 flex-1">
          <label className="mb-1 block text-[11px] font-medium text-slate-500">Difficulty</label>
          <select
            value={form.difficulty}
            onChange={(e) => setForm((f) => ({ ...f, difficulty: e.target.value }))}
            className={field}
          >
            {['easy', 'medium', 'hard', 'expert'].map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>
        <div className="w-28">
          <label className="mb-1 block text-[11px] font-medium text-slate-500">Days to do it</label>
          <input
            type="number"
            min={1}
            max={365}
            value={form.dueOffsetDays}
            onChange={(e) => setForm((f) => ({ ...f, dueOffsetDays: e.target.value }))}
            className={field}
          />
        </div>
        <div className="flex gap-2">
          <button onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-xs text-slate-600 hover:bg-muted">Cancel</button>
          <button onClick={add} disabled={busy} className={primaryBtn}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
          </button>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Counted from the day it reaches each candidate, so a late arrival gets the same window.
      </p>
    </div>
  );
}
