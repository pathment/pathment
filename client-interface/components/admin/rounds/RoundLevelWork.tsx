'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Info, Plus, Trash2 } from 'lucide-react';
import { useApiQuery } from '@/lib/query';
import { poolApi, type RoadmapOption } from '@/lib/services/pool-api';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { AssignTaskDrawer, type LevelWork } from '@/components/mentor/AssignTaskDrawer';
import type { LinearRoadmap } from '@/lib/hooks/mentor';
import { DIFFICULTY_POINTS_FALLBACK, EmptyState, Spinner, pts } from '@/components/admin/pools/poolUi';

// What a step with no duration of its own gets at assign time
// (linearRoadmapService). Shown so the screen never implies "no deadline".
const DEFAULT_DAYS = 7;

/**
 * What each level is set to do.
 *
 * A level can be given several pieces of work, through the same Assign a task
 * drawer a mentor uses: steps picked from a roadmap, or a piece written here.
 * Whatever a level is given reaches everybody already at it at once, and
 * anybody who joins at it later on the way in. A level with nothing gets
 * nothing — no work, and no email.
 *
 * Deadlines are per person. Each piece is due N days after it reaches THAT
 * candidate, so a late arrival gets the same window as an early one.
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
  const [adding, setAdding] = useState<{ key: string; label: string } | null>(null);

  /**
   * Every level the round could set work for: the intake's, plus any already
   * named by a rule. Deduped by key AND by label, because a rule written
   * against a level's label where the intake stores a key ("Beg" against
   * `beg`) used to show the level twice. The intake's own level wins.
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

  const curve = { ...DIFFICULTY_POINTS_FALLBACK, ...(round.settings.scoringPolicy?.difficultyPoints || {}) };
  const worth = (difficulty?: string | null) => curve[(difficulty || 'medium') as keyof typeof curve] ?? curve.medium;
  const roadmaps: RoadmapOption[] = useMemo(() => options.data?.roadmaps || [], [options.data]);
  const roadmapById = useMemo(() => new Map(roadmaps.map((r) => [r.id, r])), [roadmaps]);

  /** The round's own roadmaps (work written for a level), which are not offered as something to pick from. */
  const ownIds = useMemo(() => new Set(
    roadmaps.filter((r) => r.name.startsWith(`${round.name} — `)).map((r) => r.id)
      .concat(round.levelRules.filter((r) => r.own).map((r) => r.roadmapId)),
  ), [roadmaps, round.name, round.levelRules]);

  /** The programme's roadmaps, in the shape the Assign drawer reads. */
  const pickable: LinearRoadmap[] = useMemo(() => roadmaps
    .filter((r) => !ownIds.has(r.id) && r.steps.length > 0)
    .map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description || undefined,
      source: 'org',
      published: r.published,
      skillTags: [],
      programId: round.programId,
      steps: r.steps.map((s, i) => ({
        id: s.id,
        title: s.title,
        type: s.type,
        taskOrder: s.taskOrder ?? i + 1,
        difficulty: s.difficulty ?? null,
        dueOffsetDays: s.dueOffsetDays ?? null,
      })),
    })), [roadmaps, ownIds, round.programId]);

  /** Everything one level is set to do, across every roadmap it draws on. */
  const workFor = (level: string) => round.levelRules
    .filter((r) => r.level === level)
    .flatMap((rule) => {
      const roadmap = roadmapById.get(rule.roadmapId);
      if (!roadmap) return [];
      const own = rule.own || ownIds.has(roadmap.id);
      return roadmap.steps
        .map((step, index) => ({ step, index }))
        .filter(({ index }) => !rule.stepIndexes || rule.stepIndexes.includes(index))
        .map(({ step }) => ({ step, from: own ? null : roadmap.name }));
    });

  const reload = () => { void options.refetch(); onChange(); };

  const remove = async (level: string, stepId: string, title: string) => {
    if (!window.confirm(`Take "${title}" off this level? It is taken back from anybody at the level still doing it. Work already handed in is kept.`)) return;
    try {
      const out = await roundApi.removeWork(round.id, stepId, level);
      toast.success(out.cancelled
        ? `Removed, and taken back from ${out.cancelled} candidate${out.cancelled === 1 ? '' : 's'}`
        : 'Removed');
      reload();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not remove it'));
    }
  };

  const addToLevel = (level: string) => async (work: LevelWork): Promise<string> => {
    const out = work.source === 'roadmap'
      ? await roundApi.addLevelSteps(round.id, { level, roadmapId: work.roadmapId, stepIndexes: work.stepIndexes })
      : await roundApi.addWork(round.id, {
        level,
        title: work.title,
        description: work.description || undefined,
        type: work.type,
        difficulty: work.difficulty,
        deliverable: work.deliverable,
        dueOffsetDays: work.dueOffsetDays,
        acceptanceCriteria: work.acceptanceCriteria,
        openSourceOrgIds: work.openSourceOrgIds,
        talkIds: work.talkIds,
        courseId: work.courseId,
      });
    return out.given
      ? `Added, and given to ${out.given} candidate${out.given === 1 ? '' : 's'} at this level`
      : 'Added. Anybody who joins at this level is given it.';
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
          Whatever you add to a level is given to everybody at it straight away, and to anybody who joins at it
          later. Days are counted from the day the work reaches each person. A level with no work gives its
          candidates nothing, and tells them nothing.
        </span>
      </p>

      <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border">
        {levels.map((level) => {
          const work = workFor(level.key);
          const total = work.reduce((sum, w) => sum + worth(w.step.difficulty), 0);
          return (
            <li key={level.key} className="p-4 sm:px-5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">{level.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {work.length
                      ? <>{work.length} piece{work.length === 1 ? '' : 's'} of work, worth {pts(total)} in total</>
                      : 'No work — nobody at this level is given anything'}
                  </p>
                </div>
                {canAssign && (
                  <button
                    onClick={() => setAdding(level)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-brand-700 hover:border-brand-300 hover:bg-brand-50"
                  >
                    <Plus className="h-4 w-4" /> Add work
                  </button>
                )}
              </div>

              {work.length > 0 && (
                <ul className="mt-3 divide-y divide-border rounded-lg bg-muted/50 px-3">
                  {work.map(({ step, from }) => {
                    const days = step.dueOffsetDays ?? DEFAULT_DAYS;
                    return (
                      <li key={step.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-slate-700">{step.title}</span>
                          <span className="block truncate text-muted-foreground">
                            <span className="capitalize">{step.type.replace(/_/g, ' ')}</span>
                            {' · '}{step.difficulty || 'medium'}{' · '}{pts(worth(step.difficulty))}
                            {from && <> · from {from}</>}
                          </span>
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {days} day{days === 1 ? '' : 's'}
                          {step.dueOffsetDays == null && <span className="text-slate-400"> (default)</span>}
                        </span>
                        {canAssign && (
                          <button
                            onClick={() => void remove(level.key, step.id, step.title)}
                            aria-label={`Remove ${step.title}`}
                            className="shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {adding && (
        <AssignTaskDrawer
          mode="bulk"
          onClose={() => setAdding(null)}
          onAssigned={reload}
          clanId={round.id}
          forLevel={{ label: adding.label, roadmaps: pickable, onSubmit: addToLevel(adding.key) }}
        />
      )}
    </div>
  );
}
