'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Send } from 'lucide-react';
import { Drawer } from '@/components/shared/Drawer';
import { Person } from '@/components/shared/Person';
import { qk, useApiQuery, useInvalidate } from '@/lib/query';
import { poolApi } from '@/lib/services/pool-api';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Spinner, field, label as labelCls, primaryBtn, pts, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Give work to a lot of candidates at once.
 *
 * One at a time is the whole job when a round has twenty people in it. This
 * asks the two questions that matter — who, and what — and nothing else.
 *
 * It is NOT the same as Work by level. That sets what a level does and keeps
 * applying to whoever joins later; this is a handout to the people standing
 * here now, which is why the two live in different places and say so.
 */
export function AssignWorkDrawer({ data, onClose, onDone }: {
  data: RoundDetail; onClose: () => void; onDone: () => void;
}) {
  const { round, candidates } = data;
  const invalidate = useInvalidate();
  const [who, setWho] = useState<'everyone' | 'level' | 'picked'>('everyone');
  const [level, setLevel] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [what, setWhat] = useState<'roadmap' | 'custom'>('roadmap');
  const [roadmapId, setRoadmapId] = useState('');
  const [steps, setSteps] = useState<Set<number>>(new Set());
  const [custom, setCustom] = useState({ title: '', description: '', difficulty: 'medium', dueOffsetDays: '7' });
  const [busy, setBusy] = useState(false);

  const options = useApiQuery({
    queryKey: ['pools', 'options', round.programId],
    queryFn: () => poolApi.options(round.programId),
    errorMessage: 'Could not load the roadmaps',
  });
  const roadmaps = options.data?.roadmaps || [];
  const roadmap = roadmaps.find((r) => r.id === roadmapId);

  const levels = useMemo(() => {
    const fromIntake = (round.cohort?.levels || []).map((l) => ({ key: l.key, label: l.label || l.key }));
    if (fromIntake.length) return fromIntake;
    return [...new Set(round.levelRules.map((r) => r.level))].map((key) => ({ key, label: key }));
  }, [round.cohort, round.levelRules]);

  /** Who it would actually reach, said plainly before anybody presses anything. */
  const reach = useMemo(() => {
    const live = candidates.filter((c) => c.userId && !['withdrawn', 'disqualified'].includes(c.decision || ''));
    if (who === 'picked') return live.filter((c) => chosen.has(c.memberId));
    if (who === 'level') return live.filter((c) => c.level === level);
    return live;
  }, [candidates, who, level, chosen]);

  const toggle = (memberId: string) => setChosen((prev) => {
    const next = new Set(prev);
    if (next.has(memberId)) next.delete(memberId); else next.add(memberId);
    return next;
  });

  const assign = async () => {
    if (what === 'roadmap' && !roadmapId) { toast.error('Choose the work to give'); return; }
    if (what === 'custom' && !custom.title.trim()) { toast.error('Give the work a title'); return; }
    if (!reach.length) { toast.error('Nobody is selected'); return; }
    setBusy(true);
    try {
      const out = await roundApi.assignWork(round.id, {
        who,
        level: who === 'level' ? level : null,
        userIds: who === 'picked' ? reach.map((c) => c.userId!).filter(Boolean) : undefined,
        ...(what === 'roadmap'
          ? { roadmapId, stepIndexes: steps.size ? [...steps] : null }
          : {
            custom: {
              title: custom.title.trim(),
              description: custom.description.trim() || undefined,
              difficulty: custom.difficulty,
              dueOffsetDays: custom.dueOffsetDays ? Number(custom.dueOffsetDays) : null,
            },
          }),
      });
      const bits = [];
      if (out.assigned) bits.push(`given to ${out.assigned}`);
      if (out.alreadyHad) bits.push(`${out.alreadyHad} already had it`);
      toast.success(bits.length ? bits.join(', ') : 'Nobody to give it to');
      invalidate(qk.round.detail(round.id));
      onDone();
      onClose();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not give that work'));
    } finally { setBusy(false); }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title="Assign work"
      subtitle={round.name}
      width="lg"
      footer={(dismiss) => (
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            {reach.length === 1 ? '1 candidate' : `${reach.length} candidates`}
          </span>
          <div className="flex gap-2">
            <button onClick={dismiss} className={secondaryBtn}>Cancel</button>
            <button onClick={assign} disabled={busy || !reach.length} className={primaryBtn}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Give it to them
            </button>
          </div>
        </div>
      )}
    >
      <div className="space-y-6">
        <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-slate-600">
          A one-off handout to the people here now. To set what a <strong>level</strong> does from now on, so
          anybody joining at it is given the work automatically, use Work by level instead.
        </p>

        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Who</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {([
              ['everyone', 'Everyone in the round'],
              ['level', 'One level'],
              ['picked', 'Pick them myself'],
            ] as const).map(([key, text]) => (
              <button
                key={key}
                onClick={() => setWho(key)}
                className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
                  who === key ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-border text-slate-600 hover:border-brand-200'
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {who === 'level' && (
            <select value={level} onChange={(e) => setLevel(e.target.value)} className={`${field} mt-3`}>
              <option value="">Choose a level</option>
              {levels.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
            </select>
          )}

          {who === 'picked' && (
            <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-xl border border-border p-2">
              {candidates.filter((c) => c.userId).map((c) => (
                <li key={c.memberId}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted">
                    <input
                      type="checkbox"
                      checked={chosen.has(c.memberId)}
                      onChange={() => toggle(c.memberId)}
                      className="accent-brand-600"
                    />
                    <Person
                      person={{ name: c.name, email: c.email, avatarUrl: c.avatarUrl }}
                      size="xs"
                      secondary={c.level || 'No level'}
                      className="flex-1"
                    />
                  </label>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">What</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {([['roadmap', 'A roadmap'], ['custom', 'Write it myself']] as const).map(([key, text]) => (
              <button
                key={key}
                onClick={() => setWhat(key)}
                className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
                  what === key ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-border text-slate-600 hover:border-brand-200'
                }`}
              >
                {text}
              </button>
            ))}
          </div>

          {what === 'roadmap' ? (
            options.loading && !options.data ? <Spinner /> : (
              <>
                <select
                  value={roadmapId}
                  onChange={(e) => { setRoadmapId(e.target.value); setSteps(new Set()); }}
                  className={`${field} mt-3`}
                >
                  <option value="">Choose a roadmap</option>
                  {roadmaps.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}{r.published ? '' : ' (draft)'} · {r.stepCount} step{r.stepCount === 1 ? '' : 's'}
                    </option>
                  ))}
                </select>

                {/* Some of it, rather than all of it. Nothing ticked means all,
                    which is what somebody choosing a roadmap usually means. */}
                {roadmap && roadmap.steps.length > 0 && (
                  <div className="mt-3 rounded-xl border border-border p-3">
                    <p className="mb-2 text-xs text-muted-foreground">
                      {steps.size ? `${steps.size} step${steps.size === 1 ? '' : 's'} chosen` : 'Every step. Tick some to give only those.'}
                    </p>
                    <ul className="max-h-48 space-y-1 overflow-y-auto">
                      {roadmap.steps.map((step, i) => (
                        <li key={step.id}>
                          <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-muted">
                            <input
                              type="checkbox"
                              checked={steps.has(i)}
                              onChange={() => setSteps((prev) => {
                                const next = new Set(prev);
                                if (next.has(i)) next.delete(i); else next.add(i);
                                return next;
                              })}
                              className="accent-brand-600"
                            />
                            <span className="min-w-0 flex-1 truncate text-slate-700">{step.title}</span>
                            <span className="shrink-0 text-xs text-muted-foreground">{step.difficulty || 'medium'}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )
          ) : (
            <div className="mt-3 space-y-2">
              <input
                value={custom.title}
                onChange={(e) => setCustom((c) => ({ ...c, title: e.target.value }))}
                placeholder="What they have to do, e.g. Build a REST API"
                className={field}
              />
              <textarea
                value={custom.description}
                onChange={(e) => setCustom((c) => ({ ...c, description: e.target.value }))}
                rows={3}
                placeholder="The brief (optional)"
                className={field}
              />
              <div className="flex flex-wrap gap-2">
                <div className="min-w-32 flex-1">
                  <label className={labelCls} htmlFor="assign-difficulty">Difficulty</label>
                  <select
                    id="assign-difficulty"
                    value={custom.difficulty}
                    onChange={(e) => setCustom((c) => ({ ...c, difficulty: e.target.value }))}
                    className={field}
                  >
                    {['easy', 'medium', 'hard', 'expert'].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div className="w-32">
                  <label className={labelCls} htmlFor="assign-days">Days to do it</label>
                  <input
                    id="assign-days"
                    type="number"
                    min={1}
                    max={365}
                    value={custom.dueOffsetDays}
                    onChange={(e) => setCustom((c) => ({ ...c, dueOffsetDays: e.target.value }))}
                    className={field}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Counted from the moment it reaches each candidate, so everybody gets the same window.
                Worth {pts(({ easy: 5, medium: 10, hard: 20, expert: 40 } as Record<string, number>)[custom.difficulty] ?? 10)} on this round&apos;s curve.
              </p>
            </div>
          )}
        </section>
      </div>
    </Drawer>
  );
}
