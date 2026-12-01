'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { CalendarClock, ClipboardCheck, Clock, Loader2, Plus, Trash2 } from 'lucide-react';
import { useApiQuery, useInvalidate, qk } from '@/lib/query';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { taskApi } from '@/lib/services/task-api';
import { roundApi, type RoundCandidate, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { AssignTaskDrawer } from '@/components/mentor/AssignTaskDrawer';
import { MenteeTaskDrawer } from '@/components/mentor/MenteeTaskDrawer';
import { Spinner } from '@/components/admin/pools/poolUi';

/**
 * A candidate's work, the way a mentor sees a mentee's work in clan review.
 *
 * Not a lookalike: the rows open the mentor's own task drawer, and the button
 * opens the mentor's own Assign-a-task drawer — custom task or from a
 * roadmap, every type including an Edorax course. Reviewing a candidate and
 * reviewing a mentee are the same job, so they are the same screens.
 *
 * The one thing that had to change to make the reuse possible: the admin
 * portal deliberately sends no `X-Active-Clan`, so every call here names the
 * round's clan explicitly. The server prefers an explicit clan over the
 * header anyway, which makes it the narrower question rather than a hack.
 */

const STATUS: Record<string, { label: string; cls: string }> = {
  assigned: { label: 'Assigned', cls: 'bg-slate-100 text-slate-600' },
  not_started: { label: 'Not started', cls: 'bg-slate-100 text-slate-600' },
  in_progress: { label: 'In progress', cls: 'bg-blue-50 text-blue-700' },
  submitted: { label: 'To review', cls: 'bg-amber-50 text-amber-700' },
  revision_needed: { label: 'Changes asked', cls: 'bg-amber-50 text-amber-700' },
  completed: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700' },
  cancelled: { label: 'Taken back', cls: 'bg-slate-100 text-slate-400' },
};

const fmtDue = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null);

export function RoundCandidateWork({ round, candidate, onChange, canAssign }: {
  round: RoundDetail['round'];
  candidate: RoundCandidate;
  onChange: () => void;
  canAssign: boolean;
}) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const userId = candidate.userId || '';
  const [assigning, setAssigning] = useState(false);
  const [openTask, setOpenTask] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editingDue, setEditingDue] = useState<string | null>(null);
  const [dueDraft, setDueDraft] = useState('');

  const { data, loading, refetch } = useApiQuery({
    queryKey: ['round', round.id, 'candidate-tasks', userId],
    queryFn: () => taskApi.getMenteeTasks(userId, { clanId: round.id })
      .then((r: { data?: { tasks?: Record<string, unknown>[] } }) => r?.data?.tasks ?? []),
    enabled: Boolean(userId),
    errorMessage: 'Could not load their work',
  });

  const tasks = (data || []) as Record<string, unknown>[];
  const reload = async () => {
    await refetch();
    invalidate(qk.round.detail(round.id));
    onChange();
  };

  const takeBack = async (task: Record<string, unknown>) => {
    const title = String((task.roadmapTask as { title?: string })?.title || task.title || 'this work');
    const ok = await confirm({
      title: `Take back “${title}”?`,
      description: 'It disappears from their list. Anything they have handed in is kept, and a course seat is released.',
      confirmLabel: 'Take it back',
      variant: 'danger',
    });
    if (!ok) return;
    setBusy(String(task.id));
    try {
      await roundApi.takeWorkBack(round.id, String(task.id));
      toast.success('Taken back');
      await reload();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not take that work back'));
    } finally { setBusy(null); }
  };

  const saveDue = async (task: Record<string, unknown>) => {
    if (!dueDraft) { setEditingDue(null); return; }
    setBusy(String(task.id));
    try {
      await taskApi.updateTask(String(task.id), { dueDate: dueDraft });
      toast.success('Deadline moved');
      setEditingDue(null);
      await reload();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not move the deadline'));
    } finally { setBusy(null); }
  };

  if (!userId) {
    return (
      <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-slate-600">
        They have been invited but have not made an account yet, so there is nothing to give them.
      </p>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-slate-400" aria-hidden="true" />
          <h3 className="text-sm font-medium text-slate-900">Their work</h3>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-slate-600">{tasks.length}</span>
        </div>
        {canAssign && (
          <button
            onClick={() => setAssigning(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-brand-300 hover:text-brand-700"
          >
            <Plus className="h-4 w-4" /> Assign task
          </button>
        )}
      </div>

      {loading && !data ? <div className="p-6"><Spinner /></div> : tasks.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500">
          Nothing yet. Set work for their level, or assign them something directly.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {tasks.map((t) => {
            const id = String(t.id);
            const step = (t.roadmapTask || {}) as { title?: string; type?: string; pointsBase?: number };
            const status = String(t.status || 'assigned');
            const meta = STATUS[status] || STATUS.assigned;
            const due = fmtDue((t.dueDate as string) || null);
            const overdue = t.dueDate && status !== 'completed' && new Date(t.dueDate as string).getTime() < Date.now();
            const points = (t.points as number) ?? (t.pointsBase as number) ?? step.pointsBase;
            const source = t.isCustomTask ? 'Custom' : ((t.roadmapName as string) || 'Roadmap');
            const type = step.type ? String(step.type).charAt(0).toUpperCase() + String(step.type).slice(1) : null;

            return (
              <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
                <button onClick={() => setOpenTask(t)} className="group min-w-48 flex-1 text-left">
                  <p className="truncate text-sm font-medium text-slate-900 group-hover:text-brand-600 group-hover:underline">
                    {step.title || (t.title as string) || 'Task'}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {[source, type, points != null ? `${points} pts` : null].filter(Boolean).join(' · ')}
                  </p>
                </button>

                {editingDue === id ? (
                  <span className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={dueDraft}
                      onChange={(e) => setDueDraft(e.target.value)}
                      className="rounded-lg border border-border bg-card px-2 py-1 text-xs"
                    />
                    <button onClick={() => saveDue(t)} disabled={busy === id} className="rounded-lg bg-brand-600 px-2 py-1 text-xs font-medium text-white">
                      {busy === id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Save'}
                    </button>
                    <button onClick={() => setEditingDue(null)} className="px-1 text-xs text-slate-500">Cancel</button>
                  </span>
                ) : due && (
                  <span className={`shrink-0 text-xs tabular-nums ${overdue ? 'font-medium text-rose-600' : 'text-slate-500'}`}>
                    <Clock className="mr-1 inline h-3 w-3" aria-hidden="true" />{due}
                  </span>
                )}

                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${meta.cls}`}>{meta.label}</span>

                {canAssign && status !== 'cancelled' && (
                  <span className="flex shrink-0 items-center gap-0.5">
                    <button
                      onClick={() => { setEditingDue(id); setDueDraft(t.dueDate ? String(t.dueDate).slice(0, 10) : ''); }}
                      aria-label="Change the deadline"
                      title="Change the deadline"
                      className="rounded p-1.5 text-slate-400 hover:bg-muted hover:text-brand-600"
                    >
                      <CalendarClock className="h-3.5 w-3.5" />
                    </button>
                    {!['submitted', 'completed'].includes(status) && (
                      <button
                        onClick={() => takeBack(t)}
                        disabled={busy === id}
                        aria-label="Take this work back"
                        title="Take this work back"
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* The mentor's own drawers, not copies of them. */}
      {openTask && (
        <MenteeTaskDrawer
          task={openTask}
          onClose={() => setOpenTask(null)}
          onChanged={() => { void reload(); }}
        />
      )}
      {assigning && (
        <AssignTaskDrawer
          mode="single"
          clanId={round.id}
          mentee={{
            id: userId,
            name: candidate.name || candidate.email,
            avatarUrl: candidate.avatarUrl,
            level: candidate.level || undefined,
            clanName: round.name,
          }}
          onClose={() => setAssigning(false)}
          onAssigned={() => { void reload(); }}
        />
      )}
    </div>
  );
}
