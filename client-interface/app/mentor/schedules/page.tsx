'use client';

import { useEffect, useState } from 'react';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { TaskScheduleFields } from '@/components/mentor/TaskScheduleFields';
import { ReviewHistoryCalendar } from '@/components/mentor/ReviewHistoryCalendar';
import { toast } from 'sonner';
import {
  CalendarClock, ListVideo, Plus, Trash2, Loader2, Check, X, Clock, User, LayoutGrid, Users, Route, Repeat, Download, Search, Pencil, FileJson, Copy, CalendarRange, Zap, CheckSquare, ChevronDown,
} from 'lucide-react';
import { useMentorSchedule, useScheduleTemplates, useMentorCohort, useMentorRoadmaps, type ScheduleTemplate } from '@/lib/hooks/mentor';
import { meetingsApi, type AvailabilityRule } from '@/lib/services/meetings-api';
import { scheduleApi, type ScheduleSlot } from '@/lib/services/schedule-api';
import { mentorApi } from '@/lib/services/mentor-api';
import { Drawer } from '@/components/shared/Drawer';
import { ScheduleJsonPanel } from '@/components/shared/ScheduleJsonPanel';
import { MultiDaySelectDropdown, DAYS_LIST } from '@/components/shared';
import { downloadScheduleTemplateJson } from '@/lib/utils/schedule-json';
import { getBrowserTimeZone, formatMeeting } from '@/lib/utils/datetime';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { MenteeTargetSelector } from '@/components/mentor/MenteeTargetSelector';
import { MealTalksTab } from '@/components/mentor/MealTalksTab';
import { useClan, isHistoricalMentorScope } from '@/lib/context/ClanContext';
import { Avatar } from '@/components/shared/Avatar';

const DURATIONS = [15, 30, 45, 60];
const SLOT_DAYS = ['everyday', 'weekdays', 'weekends'];
const TASK_TYPES = ['discussion', 'project', 'reading', 'assignment', 'exercise'];
const RECURRENCES = ['daily', 'weekly', 'once'];
const field = 'border border-slate-300 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500';

// ───────────────────────── Templates tab ─────────────────────────
interface DraftBlock { id?: string; label: string; time: string; days: string; bookable: boolean }

// A sensible starting day-shape so "New schedule" is never blank (the mentor
// tweaks/removes from here instead of building from scratch).
const DEFAULT_BLOCKS: DraftBlock[] = [
  { label: 'Morning check-in', time: '09:00', days: 'weekdays', bookable: false },
  { label: 'Core work', time: '10:00', days: 'weekdays', bookable: false },
  { label: 'Mentor office hours', time: '16:00', days: 'weekdays', bookable: true },
  { label: 'Evening reflection', time: '18:00', days: 'weekdays', bookable: false },
  { label: 'Weekend catch-up', time: '11:00', days: 'weekends', bookable: false },
];

function TemplatesTab() {
  const { local, org, loading, refetch } = useScheduleTemplates();
  const { cohort } = useMentorCohort();
  const { clans, activeClanId } = useClan();
  const historical = isHistoricalMentorScope(clans, activeClanId);
  const confirm = useConfirm();
  const [editing, setEditing] = useState<ScheduleTemplate | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [assignFor, setAssignFor] = useState<ScheduleTemplate | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <button onClick={() => setEditing('new')} disabled={historical} title={historical ? 'Completed programs are read-only' : undefined} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"><Plus className="w-4 h-4" />New schedule</button>
      </div>

      {loading ? <div className="flex justify-center py-12"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div> : (
        <>
          <section>
            <h3 className="text-slate-900 dark:text-slate-100 font-semibold mb-3">My schedules</h3>
            {local.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">No schedules yet. Create one to assign to your mentees.</p> : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {local.map((t) => (
                  <div key={t.id} className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs hover:border-brand-300 dark:hover:border-brand-500/40 hover:shadow-sm transition-all flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">{t.name}</h4>
                        <div className="flex items-center gap-1 shrink-0">
                          <button onClick={() => setEditing(t)} disabled={historical} aria-label="Edit schedule" className="p-1.5 text-slate-400 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-40"><Pencil className="w-3.5 h-3.5" /></button>
                          <button onClick={() => downloadScheduleTemplateJson(t)} aria-label="Export as JSON" title="Export as JSON" className="p-1.5 text-slate-400 hover:text-brand-600 dark:hover:text-brand-400 transition-colors"><FileJson className="w-3.5 h-3.5" /></button>
                          <button onClick={async () => { if (!(await confirm({ title: `Delete "${t.name}"?`, description: 'This schedule template will be permanently removed.', variant: 'danger', confirmLabel: 'Delete' }))) return; setBusy(t.id); try { await scheduleApi.deleteTemplate(t.id); refetch(); } finally { setBusy(null); } }} disabled={historical} title={historical ? 'Completed programs are read-only' : undefined} aria-label="Delete schedule" className="p-1.5 text-slate-400 hover:text-red-500 transition-colors disabled:opacity-40"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.blocks.length} block{t.blocks.length === 1 ? '' : 's'}</p>
                      
                      <ol className="mt-3 space-y-1.5">
                        {t.blocks.slice(0, 5).map((b) => (
                          <li key={b.id} className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2 truncate">
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-mono text-slate-700 dark:text-slate-300 font-semibold shrink-0">
                              {b.time || 'Flex'}
                            </span>
                            <span className="truncate">{b.label}</span>
                          </li>
                        ))}
                      </ol>
                    </div>

                    <button onClick={() => setAssignFor(t)} disabled={historical} title={historical ? 'Completed programs are read-only' : undefined} className="mt-4 w-full px-3 py-2 rounded-xl bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 text-xs font-semibold hover:bg-brand-100 dark:hover:bg-brand-500/25 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50">
                      <Users className="w-3.5 h-3.5" />Assign
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {org.length > 0 && (
            <section>
              <h3 className="text-slate-900 dark:text-slate-100 font-semibold mb-3">From your organization</h3>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {org.map((t) => (
                  <div key={t.id} className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs hover:border-brand-300 dark:hover:border-brand-500/40 hover:shadow-sm transition-all flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">{t.name}</h4>
                        <button onClick={() => downloadScheduleTemplateJson(t)} aria-label="Export as JSON" title="Export as JSON" className="p-1 text-slate-400 hover:text-brand-600 dark:hover:text-brand-400 shrink-0 transition-colors"><FileJson className="w-3.5 h-3.5" /></button>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.blocks.length} blocks</p>
                    </div>

                    <button onClick={async () => { setBusy(t.id); try { await scheduleApi.importTemplate(t.id); toast.success('Imported - now an editable copy under My schedules'); refetch(); } catch { toast.error('Failed'); } finally { setBusy(null); } }} disabled={busy === t.id}
                      className="mt-4 w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold hover:border-brand-300 dark:hover:border-brand-500/40 transition-colors inline-flex items-center justify-center gap-1.5">{busy === t.id ? <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" /> : <Download className="w-3.5 h-3.5" />}Import &amp; edit</button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {assignFor && <AssignModal template={assignFor} cohort={cohort} onClose={() => setAssignFor(null)} />}
      {editing && <ScheduleDrawer template={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refetch(); }} />}
    </div>
  );
}

/** Create OR edit a schedule template (rich time-block editor in a side drawer). */
function ScheduleDrawer({ template, onClose, onSaved }: { template: ScheduleTemplate | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(template?.name || '');
  const [desc, setDesc] = useState(template?.description || '');
  const [blocks, setBlocks] = useState<DraftBlock[]>(
    template?.blocks?.length
      ? template.blocks.map((b) => ({ id: b.id, label: b.label, time: b.time, days: b.days, bookable: !!b.bookable }))
      : DEFAULT_BLOCKS.map((b) => ({ ...b })) // new schedule starts from a ready day-shape
  );
  const [saving, setSaving] = useState(false);

  const setBlock = (i: number, p: Partial<DraftBlock>) => setBlocks((prev) => prev.map((b, idx) => idx === i ? { ...b, ...p } : b));
  const addBlock = () => setBlocks((prev) => [...prev, { label: '', time: '', days: 'weekdays', bookable: false }]);
  const removeBlock = (i: number) => setBlocks((prev) => prev.filter((_, idx) => idx !== i));

  const save = async () => {
    const clean = blocks.map((b) => ({ ...b, label: b.label.trim() })).filter((b) => b.label);
    if (!name.trim()) { toast.error('Schedule name is required'); return; }
    if (clean.length === 0) { toast.error('Add at least one time block'); return; }
    try {
      setSaving(true);
      const payload = { name: name.trim(), description: desc.trim() || undefined, blocks: clean };
      if (template) await scheduleApi.updateTemplate(template.id, payload);
      else await scheduleApi.createTemplate(payload);
      toast.success(template ? 'Schedule updated' : 'Schedule created');
      onSaved();
    } catch { toast.error('Could not save the schedule'); } finally { setSaving(false); }
  };

  return (
    <Drawer open onClose={onClose} width="lg"
      title={template ? 'Edit schedule' : 'New schedule'}
      subtitle="Define the day's time blocks. Structure only - you fill each slot per mentee after assigning."
      footer={
        <>
          <button onClick={onClose} className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-sm hover:bg-slate-50">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm inline-flex items-center gap-2 disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin text-brand-600" /> : <Check className="w-4 h-4" />}{template ? 'Save changes' : 'Create schedule'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Schedule name <span className="text-red-500">*</span></label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bootcamp Day, Interview Prep" className={`${field} w-full`} />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Description <span className="text-slate-400 font-normal">(optional)</span></label>
          <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={2} placeholder="What this day-shape is for." className={`${field} w-full resize-none`} />
        </div>
        <ScheduleJsonPanel
          current={{ name, description: desc, blocks }}
          onLoad={(p) => { if (p.name != null) setName(p.name); if (p.description != null) setDesc(p.description); setBlocks(p.blocks); }}
        />
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-sm font-medium text-slate-700">Time blocks <span className="text-red-500">*</span></label>
            <button type="button" onClick={addBlock} className="text-brand-600 hover:text-brand-700 text-sm inline-flex items-center gap-1"><Plus className="w-4 h-4" />Add block</button>
          </div>
          <div className="space-y-2">
            {blocks.map((b, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 p-2 rounded-lg border border-slate-200">
                <input value={b.label} onChange={(e) => setBlock(i, { label: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addBlock(); } }}
                  autoFocus={i === blocks.length - 1 && blocks.length > 1}
                  placeholder="Label (e.g. Core work)" className={`${field} flex-1 min-w-36`} />
                <input value={b.time} onChange={(e) => setBlock(i, { time: e.target.value })} placeholder="Time / Flexible" className={`${field} w-32`} />
                <select value={b.days} onChange={(e) => setBlock(i, { days: e.target.value })} className={`${field} capitalize`}>{SLOT_DAYS.map((d) => <option key={d} value={d}>{d}</option>)}</select>
                <label className="text-xs text-slate-500 inline-flex items-center gap-1" title="Mentees can book a 1:1 in this block"><input type="checkbox" checked={b.bookable} onChange={(e) => setBlock(i, { bookable: e.target.checked })} className="rounded border-slate-300 text-brand-600" />bookable</label>
                {blocks.length > 1 && <button onClick={() => removeBlock(i)} aria-label="Remove block" className="text-slate-400 hover:text-red-500"><Trash2 className="w-4 h-4" /></button>}
              </div>
            ))}
            <button type="button" onClick={addBlock} className="w-full rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-2 text-xs font-medium text-slate-500 hover:border-brand-300 hover:text-brand-700 inline-flex items-center justify-center gap-1"><Plus className="w-3.5 h-3.5" /> Add block</button>
          </div>
        </div>
      </div>
    </Drawer>
  );
}

function AssignModal({ template, cohort, onClose }: { template: ScheduleTemplate; cohort: any[]; onClose: () => void }) {
  // Default: assign to EVERYONE (one click). Uncheck / search to narrow.
  const [sel, setSel] = useState<Set<string>>(() => new Set(cohort.map((m: any) => m.id)));
  const [q, setQ] = useState('');
  const [saving, setSaving] = useState(false);
  const toggle = (id: string) => setSel((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const filtered = cohort.filter((m: any) => m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const allSelected = cohort.length > 0 && sel.size === cohort.length;
  const assign = async () => {
    if (!sel.size) { toast.error('Pick at least one mentee'); return; }
    try { setSaving(true); await scheduleApi.assign(template.id, [...sel]); toast.success(`Assigned to ${sel.size} mentee${sel.size === 1 ? '' : 's'}`); onClose(); }
    catch { toast.error('Could not assign'); } finally { setSaving(false); }
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title={`Assign "${template.name}"`}
      subtitle="Everyone is selected by default - search or uncheck to pick specific mentees. Then fill the slots (and use Apply to all)."
      footer={
        <>
          <button onClick={onClose} className="px-4 py-2 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">Cancel</button>
          <button onClick={assign} disabled={saving} className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50 transition-all">{saving ? <Loader2 className="w-4 h-4 animate-spin text-brand-600" /> : null}Assign{sel.size ? ` (${sel.size})` : ''}</button>
        </>
      }
    >
      {cohort.length === 0 ? <p className="text-sm text-slate-500 dark:text-slate-400">No mentees.</p> : (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search mentees…" className="w-full pl-9 pr-3 py-2 border border-slate-200 dark:border-slate-800 rounded-xl text-xs bg-card text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500" />
            </div>
            <button onClick={() => setSel(allSelected ? new Set() : new Set(cohort.map((m: any) => m.id)))} className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:text-brand-700 shrink-0 transition-colors">{allSelected ? 'Clear' : 'Select all'}</button>
          </div>
          <div className="space-y-1.5 max-h-80 overflow-y-auto p-0.5">
            {filtered.map((m: any) => {
              const isChecked = sel.has(m.id);
              const photo = m.profilePictureUrl || m.avatarUrl;
              const initials = m.avatar || m.name.slice(0, 2).toUpperCase();
              return (
                <label key={m.id} className={`flex items-center gap-3 p-2.5 rounded-xl border text-xs font-medium cursor-pointer transition-all ${isChecked ? 'border-brand-300 dark:border-brand-500/40 bg-brand-50/60 dark:bg-brand-500/10 text-brand-800 dark:text-brand-200 font-semibold' : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'}`}>
                  <input type="checkbox" checked={isChecked} onChange={() => toggle(m.id)} className="rounded border-slate-300 text-brand-600 focus:ring-brand-500 w-3.5 h-3.5 shrink-0" />
                  <Avatar name={m.name} src={photo} initials={initials} size="xs" />
                  <span className="truncate">{m.name}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </Drawer>
  );
}

// ───────────────────────── Roadmap slot editor (progress-aware) ─────────────────────────
const STEP_DONE = ['completed'];
const STEP_ACTIVE = ['assigned', 'not_started', 'in_progress', 'revision_needed', 'submitted'];

/**
 * The roadmap part of a slot. Crucially, it loads THIS mentee's real progress on
 * the chain's first roadmap, so the mentor isn't picking a start step blind:
 *  - if the roadmap is already started for them, we say so (and that saving won't
 *    re-assign or reset it) instead of silently no-op'ing — the old confusion;
 *  - otherwise the step picker marks already-done steps and defaults to the first
 *    step they haven't done yet.
 */
function RoadmapSlotEditor({ slot, menteeId, roadmaps, onPatch, refreshTick }: {
  slot: ScheduleSlot; menteeId: string; roadmaps: any[]; onPatch: (p: Partial<ScheduleSlot>) => void; refreshTick: number; // eslint-disable-line @typescript-eslint/no-explicit-any
}) {
  const head = roadmaps.find((r) => r.id === (slot.roadmapChain || [])[0]);
  const steps: { id: string; title: string }[] = head?.steps || [];
  const headId: string | undefined = head?.id;
  const [stepStatus, setStepStatus] = useState<{ index: number; status: string | null }[]>([]);
  const [statusLoading, setStatusLoading] = useState(false);

  useEffect(() => {
    if (!headId || !menteeId) { setStepStatus([]); return; }
    let active = true;
    setStatusLoading(true);
    mentorApi.getRoadmapMenteeSteps(headId, menteeId)
      .then((r: any) => { if (active) setStepStatus((r?.data?.steps ?? []).map((s: any) => ({ index: s.index, status: s.status }))); }) // eslint-disable-line @typescript-eslint/no-explicit-any
      .catch(() => { if (active) setStepStatus([]); })
      .finally(() => { if (active) setStatusLoading(false); });
    return () => { active = false; };
  }, [headId, menteeId, refreshTick]);

  const statusByIndex = new Map(stepStatus.map((s) => [s.index, s.status]));
  const isDone = (i: number) => STEP_DONE.includes(statusByIndex.get(i) || '');
  const assignedCount = stepStatus.filter((s) => s.status).length;
  const doneCount = stepStatus.filter((s) => STEP_DONE.includes(s.status || '')).length;
  const activeCount = stepStatus.filter((s) => STEP_ACTIVE.includes(s.status || '')).length;
  const started = assignedCount > 0;
  let firstUndone = 0;
  for (let i = 0; i < steps.length; i++) { if (!isDone(i)) { firstUndone = i; break; } }
  const nextTitle = steps[firstUndone]?.title;

  // Once progress loads, never leave the start step pointing at a finished step.
  useEffect(() => {
    if (!steps.length || !stepStatus.length) return;
    if (isDone(slot.startStep ?? 0)) onPatch({ startStep: firstUndone });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepStatus]);

  return (
    <div className="rounded-xl bg-muted/40 border border-border/50 p-4 space-y-3">
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 text-xs font-semibold border border-brand-200/60 dark:border-brand-500/30">
        <Route className="w-3.5 h-3.5" />
        Roadmap Chain (in order)
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(slot.roadmapChain || []).map((rid, i) => {
          const rm = roadmaps.find((r) => r.id === rid);
          return (
            <span key={rid} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-brand-500/20 text-brand-200 text-xs font-semibold shadow-2xs">
              {i + 1}. {rm?.name || 'Roadmap'}
              <button type="button" onClick={() => onPatch({ roadmapChain: slot.roadmapChain.filter((x) => x !== rid) })} className="text-brand-400 hover:text-red-500 transition-colors">
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          );
        })}
      </div>

      <select
        value=""
        onChange={(e) => { if (e.target.value) onPatch({ roadmapChain: [...(slot.roadmapChain || []), e.target.value] }); }}
        className="w-full rounded-xl border border-border px-3 py-2 text-xs bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs cursor-pointer"
      >
        <option value="">+ Add roadmap to chain</option>
        {roadmaps.filter((r) => !(slot.roadmapChain || []).includes(r.id)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>

      {/* Progress-aware: where to start the FIRST roadmap, given what they've done. */}
      {!headId ? null : statusLoading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" />Checking this mentee&apos;s progress…</div>
      ) : started ? (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-500">
          <p className="font-semibold">Already started for this mentee</p>
          <p className="mt-0.5 opacity-90">
            {doneCount}/{steps.length} steps done{activeCount > 0 ? `, ${activeCount} in progress` : ''}
            {doneCount < steps.length && nextTitle ? ` · next: ${nextTitle}` : ''}.
            Saving this slot won&apos;t re-assign or reset it. Manage progress from the mentee&apos;s roadmap.
          </p>
        </div>
      ) : steps.length > 1 ? (
        <div>
          <label className="block text-xs font-semibold text-foreground mb-1">Start &ldquo;{head?.name}&rdquo; at step</label>
          <select
            value={String(slot.startStep ?? firstUndone)}
            onChange={(e) => onPatch({ startStep: Number(e.target.value) })}
            className="w-full rounded-xl border border-border px-3 py-2 text-xs bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs cursor-pointer"
          >
            {steps.map((st, i) => <option key={st.id || i} value={i} disabled={isDone(i)}>{isDone(i) ? '✓ ' : ''}{i + 1}. {st.title}{isDone(i) ? ' (done)' : ''}</option>)}
          </select>
          <p className="text-xs text-muted-foreground mt-1">Skip steps they already know. Applies to the first roadmap in the chain. Saving starts it for this mentee.</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Saving starts this roadmap for the mentee.</p>
      )}
    </div>
  );
}



// ───────────────────────── Fill schedules tab ─────────────────────────
function FillTab() {
  const { cohort } = useMentorCohort();
  const { local } = useMentorRoadmaps();
  const confirm = useConfirm();
  const { clans, activeClanId } = useClan();
  const historical = isHistoricalMentorScope(clans, activeClanId);
  const HISTORICAL_TITLE = 'Completed programs are read-only';
  const [scope, setScope] = useState<'all' | 'selected' | 'single'>('all');
  const [selectedMenteeIds, setSelectedMenteeIds] = useState<Set<string>>(new Set());
  const [menteeId, setMenteeId] = useState('');
  const [q, setQ] = useState('');
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Initialize selectedMenteeIds when cohort loads
  useEffect(() => {
    if (cohort.length > 0 && selectedMenteeIds.size === 0) {
      setSelectedMenteeIds(new Set(cohort.map((m: any) => m.id)));
    }
  }, [cohort]);

  const selectedMentee = cohort.find((m: any) => m.id === menteeId);
  const filteredCohort = cohort.filter((m: any) => m.name.toLowerCase().includes(q.trim().toLowerCase()));

  // Active target mentee ID for loading slot structure
  const activeLoadId = scope === 'single' ? menteeId : (cohort[0]?.id || '');

  const load = async (id: string) => {
    if (!id) { setSlots([]); return; }
    setLoading(true);
    try {
      const r = await scheduleApi.getMenteeSchedule(id);
      const rawSlots: ScheduleSlot[] = r?.data?.schedule?.schedule ?? [];
      const sanitized = rawSlots.map((s, i) => ({ ...s, id: s.id || `slot-${i}` }));
      setSlots(sanitized);
    }
    finally { setLoading(false); }
  };
  useEffect(() => { load(activeLoadId); }, [activeLoadId]);

  const patchSlot = (slotId: string, p: Partial<ScheduleSlot>) =>
    setSlots((prev) => prev.map((s, i) => (s.id || `slot-${i}`) === slotId ? { ...s, ...p } : s));

  /** Exactly the people the buttons count. "All" is everyone listed here, so say who. */
  const targetMenteeIds = (): string[] => {
    if (scope === 'single') return menteeId ? [menteeId] : [];
    return scope === 'selected' ? [...selectedMenteeIds] : cohort.map((m) => m.id);
  };

  // Save/Apply slot config across target mentees
  const saveSlotConfig = async (slot: ScheduleSlot, slotId: string) => {
    if (!slotId) return;
    if (slot.kind === 'recurring' && slot.recurring?.startsOn && slot.recurring?.endsOn) {
      if (new Date(slot.recurring.endsOn) < new Date(slot.recurring.startsOn)) {
        toast.error("Ends On date must be after Starts On date");
        return;
      }
    }
    try {
      setBusy(slotId);
      if (scope === 'single') {
        if (!menteeId) { toast.error('Pick a mentee first'); return; }
        const res: any = await scheduleApi.updateSlot(menteeId, slotId, { kind: slot.kind, roadmapChain: slot.roadmapChain, startStep: slot.startStep, recurring: slot.recurring });
        const startedId = res?.data?.slot?.chainStarted;
        if (startedId) {
          const rm = local.find((r) => r.id === startedId);
          toast.success(`Slot saved - started "${rm?.name || 'roadmap'}" for this mentee`);
        } else {
          toast.success('Slot saved for mentee');
        }
      } else {
        const targetIds = targetMenteeIds();
        if (targetIds.length === 0) {
          toast.error('Select at least one mentee');
          return;
        }
        const r: any = await scheduleApi.applySlotToAll(slotId, { kind: slot.kind, roadmapChain: slot.roadmapChain, startStep: slot.startStep, recurring: slot.recurring }, targetIds);
        const count = r?.data?.applied ?? 0;
        const skipped: { name: string; reason: string }[] = r?.data?.skipped ?? [];
        /**
         * Say who was left alone, by name.
         *
         * This used to overwrite every copy of the block silently, so a mentee
         * who had moved their deep-work slot to the evening would find it back
         * at 10am with nothing to explain it. They are skipped now — but a
         * mentor who is told "applied to 18" and not told about the other two
         * would reasonably believe everybody got it.
         */
        if (skipped.length) {
          toast.success(`Applied "${slot.label}" to ${count} mentee${count === 1 ? '' : 's'}`, {
            description: `Left unchanged for ${skipped.map((x) => x.name).join(', ')}. They had made this block their own.`,
            duration: 8000,
          });
        } else {
          toast.success(`Applied "${slot.label}" to ${count} mentee${count === 1 ? '' : 's'}`);
        }
      }
      setRefreshTick((t) => t + 1);
    } catch { toast.error('Could not save slot config'); } finally { setBusy(null); }
  };

  // Generate recurring tasks immediately for target mentees.
  const activateSlot = async (slot: ScheduleSlot, slotId: string) => {
    if (!slotId) return;
    try {
      setBusy(slotId + ':activate');
      const targetIds = targetMenteeIds();
      if (targetIds.length === 0) { toast.error(scope === 'single' ? 'Pick a mentee first' : 'Select at least one mentee'); return; }
      const r: any = await scheduleApi.activateSlot(slotId, targetIds);
      const created = r?.data?.createdTasks ?? 0;
      const updated = r?.data?.updatedTasks ?? 0;
      const applied = r?.data?.appliedMentees ?? 0;
      if (created > 0) {
        toast.success(`Generated ${created} recurring task(s) for ${applied} mentee(s)`);
      } else if (updated > 0) {
        toast.success(`Updated ${updated} recurring task(s) for ${applied} mentee(s)`);
      } else {
        toast.info(`Tasks already up-to-date for ${applied} mentee(s)`);
      }
    } catch {
      toast.error('Could not activate recurring tasks');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Target Scope Control Panel */}
      <MenteeTargetSelector
        scope={scope}
        setScope={setScope}
        cohort={cohort}
        selectedMenteeIds={selectedMenteeIds}
        setSelectedMenteeIds={setSelectedMenteeIds}
        menteeId={menteeId}
        setMenteeId={setMenteeId}
      />

      {scope === 'single' && !menteeId ? null
        : loading ? <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-brand-600" /></div>
        : slots.length === 0 ? <p className="text-sm text-slate-500">No schedule yet. Schedule a task from My mentees, or assign a template from the Templates tab.</p>
        : (
          <div className="space-y-3">
            {slots.map((s, idx) => {
              const slotId = s.id || `slot-${idx}`;
              // Set for many mentees at once on its own tab; saving it here would stop the talks.
              if (s.kind === 'playlist') {
                return (
                  <div key={slotId} className="flex items-center gap-2.5 rounded-2xl border border-border bg-card p-5">
                    <ListVideo className="h-4 w-4 shrink-0 text-brand-600" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground">{s.label}</p>
                      <p className="text-xs text-muted-foreground">{s.time} · a talk each day from {s.playlist?.title}. Change it in Talks with meals.</p>
                    </div>
                  </div>
                );
              }
              return (
                <div key={slotId} className="bg-card rounded-2xl border border-border p-5 shadow-xs transition-all">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-3 pb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-brand-400 flex items-center justify-center shrink-0">
                        {s.kind === 'recurring' ? <Repeat className="w-4 h-4" /> : s.kind === 'roadmap' ? <Route className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
                      </div>
                      <div>
                        <h4 className="font-semibold text-slate-900 dark:text-slate-100 text-sm">{s.label}</h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{s.recurring?.task ? `${s.recurring.timeLocal} · ${s.recurring.mode === 'once' ? `Once on ${s.recurring.startsOn}` : 'Weekly'}` : `${s.time || 'Flexible'} · ${s.days}`}</p>
                      </div>
                    </div>

                    <div className="relative">
                      <select
                        value={s.kind}
                        onChange={(e) => patchSlot(slotId, { kind: e.target.value as any })}
                        className="appearance-none pl-3 pr-8 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500 cursor-pointer shadow-2xs"
                      >
                        <option value="empty">Empty</option>
                        <option value="roadmap">Roadmap chain</option>
                        <option value="recurring">Scheduled task</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    </div>
                  </div>

                {s.kind === 'roadmap' && (
                  <RoadmapSlotEditor slot={s} menteeId={menteeId || cohort[0]?.id || ''} roadmaps={local} onPatch={(p) => patchSlot(s.id, p)} refreshTick={refreshTick} />
                )}

                {s.kind === 'recurring' && !s.recurring?.task && (
                  <div className="rounded-xl bg-muted/40 border border-border/50 p-4 space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 text-xs font-semibold border border-brand-200/60 dark:border-brand-500/30">
                        <Repeat className="w-3.5 h-3.5" />
                        Task timing
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                        Task Title <span className="text-red-500">*</span>
                      </label>
                      <input
                        value={s.recurring?.title || ''}
                        onChange={(e) => patchSlot(s.id, {
                          recurring: { ...(s.recurring || { title: '', type: 'discussion' }), title: e.target.value }
                        })}
                        placeholder="e.g. Weekly Mindset & Goal Reflection"
                        className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs"
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Task Type</label>
                        <select
                          value={s.recurring?.type || 'discussion'}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), type: e.target.value }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 capitalize focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs cursor-pointer"
                        >
                          {TASK_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Repeat On (Days of Week)</label>
                        <MultiDaySelectDropdown
                          selectedDays={
                            Array.isArray(s.recurring?.daysOfWeek) && s.recurring!.daysOfWeek.length > 0
                              ? s.recurring!.daysOfWeek
                              : [s.recurring?.dayOfWeek ?? 1]
                          }
                          onChange={(finalDays) => {
                            patchSlot(s.id, {
                              recurring: {
                                ...(s.recurring || { title: '', type: 'discussion' }),
                                daysOfWeek: finalDays,
                                dayOfWeek: finalDays[0]
                              }
                            });
                          }}
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Time</label>
                        <input
                          type="time"
                          value={s.recurring?.timeLocal || '09:00'}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), timeLocal: e.target.value }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Frequency</label>
                        <select
                          value={s.recurring?.intervalWeeks || 1}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), intervalWeeks: Number(e.target.value) }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs cursor-pointer"
                        >
                          <option value={1}>Every week</option>
                          <option value={2}>Every 2 weeks</option>
                          <option value={3}>Every 3 weeks</option>
                          <option value={4}>Every 4 weeks (Monthly)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Due in (Days)</label>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={s.recurring?.dueOffsetDays || 7}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), dueOffsetDays: Number(e.target.value) }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Starts On</label>
                        <input
                          type="date"
                          value={s.recurring?.startsOn || new Date().toISOString().split('T')[0]}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), startsOn: e.target.value }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Ends On</label>
                        <input
                          type="date"
                          value={s.recurring?.endsOn || ''}
                          onChange={(e) => patchSlot(s.id, {
                            recurring: { ...(s.recurring || { title: '', type: 'discussion' }), endsOn: e.target.value || undefined }
                          })}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 shadow-2xs"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {s.kind === 'recurring' && s.recurring?.task && <div className="mt-4 space-y-3">
                  <p className="text-sm font-medium">{s.recurring.title} <span className="text-xs text-muted-foreground capitalize">· {s.recurring.type.replace('_', ' ')}</span></p>
                  <TaskScheduleFields allowNow={false} value={{ mode: s.recurring.mode || 'weekly', startsOn: s.recurring.startsOn || '', timeLocal: s.recurring.timeLocal || '09:00', timezone: s.recurring.timezone || 'UTC', daysOfWeek: s.recurring.daysOfWeek || [s.recurring.dayOfWeek ?? 1], dueOffsetDays: s.recurring.dueOffsetDays || 7, intervalWeeks: s.recurring.intervalWeeks || 1, endsOn: s.recurring.endsOn || '' }} onChange={value => patchSlot(s.id, { recurring: { ...s.recurring!, ...value, mode: value.mode === 'now' ? 'once' : value.mode } })} />
                  <p className="text-xs text-muted-foreground">Changes apply to tasks that haven’t been created yet. Existing assignments keep their details.</p>
                </div>}

                <div className="flex items-center justify-end gap-2.5 mt-4 pt-3">
                  {s.kind !== 'empty' && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!(await confirm({
                          title: 'Clear this slot?',
                          description: `This will change the slot "${s.label}" to Empty, stopping any active schedules.`,
                          variant: 'danger',
                          confirmLabel: 'Clear Slot'
                        }))) return;

                        const clearedSlot: ScheduleSlot = { ...s, kind: 'empty', roadmapChain: [], startStep: 0, recurring: null };
                        patchSlot(slotId, clearedSlot);
                        await saveSlotConfig(clearedSlot, slotId);
                      }}
                      disabled={busy === slotId || historical}
                      title={historical ? HISTORICAL_TITLE : undefined}
                      className="mr-auto text-xs font-semibold text-red-600 hover:text-red-700 hover:underline transition-colors disabled:opacity-50"
                    >
                      Clear Slot
                    </button>
                  )}
                  {s.kind === 'recurring' && (
                    <button
                      type="button"
                      onClick={() => activateSlot(s, slotId)}
                      disabled={busy === slotId + ':activate' || historical}
                      title={historical ? HISTORICAL_TITLE : 'Generate recurring tasks for next occurrence immediately across target mentees'}
                      className="px-3.5 py-2 bg-brand-50 dark:bg-brand-500/15 border border-brand-200/80 dark:border-brand-500/30 text-brand-700 dark:text-brand-300 hover:bg-brand-100 dark:hover:bg-brand-500/25 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      {busy === slotId + ':activate' ? <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" /> : <Zap className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />}
                      Activate now {scope === 'selected' ? `(${selectedMenteeIds.size})` : scope === 'all' ? `(${cohort.length})` : ''}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => saveSlotConfig(s, slotId)}
                    disabled={busy === slotId || historical}
                    title={historical ? HISTORICAL_TITLE : undefined}
                    className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-semibold shadow-xs inline-flex items-center gap-1.5 transition-all disabled:opacity-50"
                  >
                    {busy === slotId ? <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" /> : <Check className="w-3.5 h-3.5" />}
                    {scope === 'single' ? 'Save slot' : `Save & Apply ${scope === 'selected' ? `(${selectedMenteeIds.size})` : `(${cohort.length})`}`}
                  </button>
                </div>
              </div>
            );
          })}
          </div>
        )}
    </div>
  );
}

// ───────────────────────── Weekly recurring availability ─────────────────────────
// Monday-first display order, mapped to JS weekday numbers (0=Sun … 6=Sat).
/** "2:00 PM" or "14:00" → "14:00". Empty when it is neither. */
function to24Hour(input: string): string {
  const raw = String(input || '').trim().toUpperCase();
  const twelve = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (twelve) {
    let hour = Number(twelve[1]) % 12;
    if (twelve[3] === 'PM') hour += 12;
    return `${String(hour).padStart(2, '0')}:${twelve[2]}`;
  }
  return /^\d{2}:\d{2}$/.test(raw) ? raw : '';
}

/** "14:00" + 30 → "14:30", clamped to the end of the day. */
function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number);
  const total = Math.min(23 * 60 + 59, h * 60 + m + Math.max(1, minutes));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_LABEL: Record<number, string> = { 0: 'Sunday', 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday' };
type TimeRange = { start: string; end: string };
type DayHours = { enabled: boolean; ranges: TimeRange[] };
const DEFAULT_RANGE = (): TimeRange => ({ start: '18:00', end: '21:00' });
const emptyWeek = (): Record<number, DayHours> => {
  const w: Record<number, DayHours> = {};
  DAY_ORDER.forEach((d) => { w[d] = { enabled: false, ranges: [DEFAULT_RANGE()] }; });
  return w;
};

function RecurringHoursEditor({ onSaved, reloadKey = 0 }: { onSaved: () => void; reloadKey?: number }) {
  const [week, setWeek] = useState<Record<number, DayHours>>(emptyWeek);
  const [slotMins, setSlotMins] = useState(30);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // `reloadKey` changes when a weekly rule is added from the calendar above,
  // so this editor and that calendar cannot show different weeks.
  useEffect(() => {
    meetingsApi.getRules().then((r: any) => {
      const rules: AvailabilityRule[] = r?.data?.rules ?? [];
      const w = emptyWeek();
      DAY_ORDER.forEach((d) => { w[d] = { enabled: false, ranges: [] }; });
      rules.forEach((rule) => {
        if (!w[rule.weekday]) w[rule.weekday] = { enabled: false, ranges: [] };
        w[rule.weekday].enabled = true;
        w[rule.weekday].ranges.push({ start: rule.startTime, end: rule.endTime });
      });
      DAY_ORDER.forEach((d) => { if (w[d].ranges.length === 0) w[d].ranges = [DEFAULT_RANGE()]; });
      setWeek(w);
      if (rules.length) setSlotMins(rules[0].slotMins || 30);
    }).catch(() => {}).finally(() => setLoading(false));
  }, [reloadKey]);

  const toggle = (d: number) => setWeek((w) => ({ ...w, [d]: { ...w[d], enabled: !w[d].enabled } }));
  const setRange = (d: number, i: number, key: keyof TimeRange, val: string) =>
    setWeek((w) => ({ ...w, [d]: { ...w[d], ranges: w[d].ranges.map((r, idx) => (idx === i ? { ...r, [key]: val } : r)) } }));
  const addRange = (d: number) => setWeek((w) => ({ ...w, [d]: { ...w[d], ranges: [...w[d].ranges, DEFAULT_RANGE()] } }));
  const removeRange = (d: number, i: number) =>
    setWeek((w) => { const ranges = w[d].ranges.filter((_, idx) => idx !== i); return { ...w, [d]: { ...w[d], ranges: ranges.length ? ranges : [DEFAULT_RANGE()] } }; });
  const applyToAll = (d: number) =>
    setWeek((w) => { const src = w[d].ranges; const next = { ...w }; DAY_ORDER.forEach((k) => { next[k] = { enabled: true, ranges: src.map((r) => ({ ...r })) }; }); return next; });

  const save = async () => {
    const rules: AvailabilityRule[] = [];
    for (const d of DAY_ORDER) {
      if (!week[d].enabled) continue;
      for (const r of week[d].ranges) {
        if (!r.start || !r.end) { toast.error(`Set both times on ${DAY_LABEL[d]}`); return; }
        if (r.end <= r.start) { toast.error(`${DAY_LABEL[d]}: end time must be after start time`); return; }
        rules.push({ weekday: d, startTime: r.start, endTime: r.end, slotMins });
      }
    }
    try {
      setSaving(true);
      await meetingsApi.saveRules(rules, getBrowserTimeZone());
      toast.success(rules.length ? 'Weekly hours saved. Mentees can book these every week.' : 'Weekly hours cleared');
      onSaved();
    } catch (e: any) { toast.error(e?.response?.data?.message || 'Could not save your weekly hours'); }
    finally { setSaving(false); }
  };

  return (
    <section className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-slate-900 dark:text-slate-100 font-semibold flex items-center gap-2">
            <CalendarRange className="w-4 h-4 text-brand-600 dark:text-brand-400" />
            Weekly hours
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Set the hours you&apos;re free each week once. They recur, and mentees can book a slot any week.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Slot length</label>
          <select
            value={slotMins}
            onChange={(e) => setSlotMins(Number(e.target.value))}
            className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500 cursor-pointer shadow-2xs"
          >
            {DURATIONS.map((d) => <option key={d} value={d}>{d} min</option>)}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-brand-600" /></div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {DAY_ORDER.map((d) => {
            const day = week[d];
            return (
              <div key={d} className="py-3 flex flex-col sm:flex-row sm:items-start gap-3">
                <label className="flex items-center gap-2.5 w-32 shrink-0 pt-1.5 cursor-pointer select-none">
                  <input type="checkbox" checked={day.enabled} onChange={() => toggle(d)} className="w-4 h-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500" />
                  <span className={`text-xs font-semibold ${day.enabled ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'}`}>{DAY_LABEL[d]}</span>
                </label>
                {!day.enabled ? (
                  <span className="text-xs text-slate-400 dark:text-slate-600 pt-1.5">Unavailable</span>
                ) : (
                  <div className="flex-1 space-y-2">
                    {day.ranges.map((r, i) => (
                      <div key={i} className="flex items-center gap-2 flex-wrap">
                        <input
                          type="time"
                          value={r.start}
                          onChange={(e) => setRange(d, i, 'start', e.target.value)}
                          className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500 shadow-2xs"
                        />
                        <span className="text-slate-400 text-xs">–</span>
                        <input
                          type="time"
                          value={r.end}
                          onChange={(e) => setRange(d, i, 'end', e.target.value)}
                          className="rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500 shadow-2xs"
                        />
                        <button onClick={() => addRange(d)} title="Add another range" className="grid h-8 w-8 place-items-center rounded-xl border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:border-brand-300 hover:text-brand-600 dark:hover:text-brand-400 transition-colors"><Plus className="w-3.5 h-3.5" /></button>
                        {day.ranges.length > 1 && (
                          <button onClick={() => removeRange(d, i)} title="Remove this range" className="grid h-8 w-8 place-items-center rounded-xl text-slate-400 hover:bg-red-50 dark:hover:bg-red-500/15 hover:text-red-600 transition-colors"><X className="w-3.5 h-3.5" /></button>
                        )}
                        {i === 0 && (
                          <button onClick={() => applyToAll(d)} title="Copy these hours to every day" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/15 transition-colors"><Copy className="w-3.5 h-3.5" />Apply to all</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex justify-end">
        <button onClick={save} disabled={saving || loading} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold shadow-xs disabled:opacity-50 transition-all">
          {saving ? <Loader2 className="w-4 h-4 animate-spin text-brand-600" /> : <Check className="w-4 h-4" />}Save weekly hours
        </button>
      </div>
    </section>
  );
}

// ───────────────────────── Availability tab (existing 1:1) ─────────────────────────
function AvailabilityTab() {
  const { availability, meetings, loading, error, refetch } = useMentorSchedule();
  const { clans, activeClanId } = useClan();
  const historical = isHistoricalMentorScope(clans, activeClanId);
  const HISTORICAL_TITLE = 'Completed programs are read-only';
  const [calendarDate, setCalendarDate] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('2:00 PM');
  const [duration, setDuration] = useState(30);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Cancelling a 1:1 opens a reason prompt (shown to the mentee).
  const [cancelFor, setCancelFor] = useState<{ id: string; who: string } | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  /** Bumped when a weekly rule is added here, so the editor below reloads. */
  const [rulesVersion, setRulesVersion] = useState(0);
  const [repeating, setRepeating] = useState(false);

  const publish = async () => {
    if (!date) { toast.error('Pick a date'); return; }
    if (!time.trim()) { toast.error('Enter a time'); return; }
    try { setAdding(true); await meetingsApi.publishSlot({ date, time: time.trim(), durationMins: duration, timezone: getBrowserTimeZone() }); toast.success('Slot published'); setDate(''); refetch(); }
    catch (e: any) { toast.error(e?.response?.data?.message || 'Could not publish'); } finally { setAdding(false); }
  };

  /**
   * Turn the time you just picked on a day into every week on that weekday.
   *
   * "I can make repetitive availability on days and with time" was the ask,
   * and the only way to do it was to scroll past the calendar to a separate
   * seven-row editor and retype what you had already chosen. Weekly hours are
   * saved as a complete set, so this reads the current rules, adds one, and
   * writes them back — then tells the editor below to reload, because two
   * views of the same week must not disagree.
   */
  const repeatWeekly = async () => {
    if (!date) { toast.error('Pick a day in the calendar first'); return; }
    const start = to24Hour(time);
    if (!start) { toast.error('Enter a time like 2:00 PM'); return; }
    const weekday = new Date(`${date}T00:00:00`).getDay();
    const end = addMinutes(start, duration);
    try {
      setRepeating(true);
      const fetched = await meetingsApi.getRules() as { data?: { rules?: AvailabilityRule[] } };
      const existing: AvailabilityRule[] = fetched?.data?.rules ?? [];
      const already = existing.some((r) => r.weekday === weekday && r.startTime === start && r.endTime === end);
      if (already) {
        toast.success(`Already repeating every ${DAY_LABEL[weekday]} at ${time.trim()}`);
        return;
      }
      await meetingsApi.saveRules(
        [...existing.map((r) => ({ weekday: r.weekday, startTime: r.startTime, endTime: r.endTime, slotMins: r.slotMins || duration })),
          { weekday, startTime: start, endTime: end, slotMins: duration }],
        getBrowserTimeZone(),
      );
      toast.success(`Every ${DAY_LABEL[weekday]} at ${time.trim()}. Mentees can book it any week.`);
      setRulesVersion((n) => n + 1);
      refetch();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not set that weekly time'));
    } finally { setRepeating(false); }
  };
  const removeSlot = async (id: string) => {
    try { setBusyId(id); await meetingsApi.deleteSlot(id); refetch(); } catch (e: any) { toast.error(e?.response?.data?.message || 'Could not remove'); } finally { setBusyId(null); }
  };
  const markDone = async (id: string) => {
    try { setBusyId(id); await meetingsApi.updateStatus(id, 'done'); refetch(); } catch { toast.error('Could not update'); } finally { setBusyId(null); }
  };
  const confirmCancel = async () => {
    if (!cancelFor) return;
    try {
      setBusyId(cancelFor.id);
      await meetingsApi.updateStatus(cancelFor.id, 'cancelled', cancelReason.trim() || undefined);
      toast.success('1:1 cancelled - the mentee has been notified');
      setCancelFor(null); setCancelReason(''); refetch();
    } catch { toast.error('Could not cancel'); } finally { setBusyId(null); }
  };
  const upcoming = meetings.filter((m) => m.status === 'scheduled');
  const dateKey = (startsAt?: string | null) => {
    if (!startsAt) return '';
    const date = new Date(startsAt);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const visibleMeetings = calendarDate ? upcoming.filter((m) => dateKey(m.startsAt) === calendarDate) : upcoming;
  const availabilityOnSelectedDay = calendarDate
    ? availability.filter((slot) => (slot.date || dateKey(slot.startsAt)) === calendarDate)
    : [];
  const calendarDates = [
    ...upcoming.map((meeting) => dateKey(meeting.startsAt)),
    ...availability.map((slot) => slot.date || dateKey(slot.startsAt)),
  ].filter(Boolean);
  const oneOffSlots = availability.filter((slot) => !slot.ruleId);
  const selectCalendarDay = (nextDate: string | null) => {
    setCalendarDate(nextDate);
    if (nextDate) setDate(nextDate);
  };


  if (loading) return <div className="flex justify-center py-12"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>;
  if (error) return <div className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 py-12 text-center"><p className="text-slate-600 dark:text-slate-400 mb-3">{error}</p><button onClick={refetch} className="text-brand-600 text-sm font-semibold">Try again</button></div>;

  return (
    <div className="space-y-6">
      <section className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-slate-900 dark:text-slate-100 font-semibold text-sm">Upcoming 1:1s</h3>
        </div>
        <div className="p-6 grid gap-5 lg:grid-cols-[minmax(240px,0.8fr)_1fr]">
          <div className="space-y-3">
            <ReviewHistoryCalendar label="Meeting calendar" unit="slot" initialDate={dateKey(new Date().toISOString())} dates={calendarDates} selected={calendarDate} onSelect={selectCalendarDay} selectableDays="all" />
            <p className="text-xs text-muted-foreground">Times shown in {getBrowserTimeZone()}. Days with a count have availability or a booked 1:1.</p>

            {/*
                The time lives with the date now.
                Picking a day in this calendar only ever FILTERED the list; to
                actually offer that day you scrolled past the weekly editor to
                a separate "One-off slot" block and retyped the date you had
                just clicked. And making it recur meant finding the right row
                in a seven-row table and typing the time a third time. Both
                answers belong next to the day you picked.
            */}
            {calendarDate ? (
              <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                <p className="text-xs font-semibold text-foreground">
                  Add a time on {new Date(`${calendarDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
                </p>
                <div className="mt-2.5 flex flex-wrap items-end gap-2">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Time
                    <input
                      value={time}
                      onChange={(e) => setTime(e.target.value)}
                      aria-label="Time"
                      className="mt-1 block w-28 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Length
                    <select
                      value={duration}
                      onChange={(e) => setDuration(Number(e.target.value))}
                      aria-label="Duration"
                      className="mt-1 block cursor-pointer rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500"
                    >
                      {DURATIONS.map((d) => <option key={d} value={d}>{d} min</option>)}
                    </select>
                  </label>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    onClick={publish}
                    disabled={adding || repeating || historical}
                    title={historical ? HISTORICAL_TITLE : undefined}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                  >
                    {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}Just this day
                  </button>
                  <button
                    onClick={repeatWeekly}
                    disabled={adding || repeating || historical}
                    title={historical ? HISTORICAL_TITLE : 'Add this time to your weekly hours'}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50 dark:text-slate-200"
                  >
                    {repeating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Repeat className="h-3.5 w-3.5" />}
                    Every {DAY_LABEL[new Date(`${calendarDate}T00:00:00`).getDay()]}
                  </button>
                </div>
                {availabilityOnSelectedDay.length > 0 && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    {availabilityOnSelectedDay.length} bookable {availabilityOnSelectedDay.length === 1 ? 'slot' : 'slots'} already open on this day.
                  </p>
                )}
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-border px-3.5 py-3 text-xs text-muted-foreground">
                Select a day to add a time to it.
              </p>
            )}
          </div>
          {visibleMeetings.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-muted/50 p-4 text-xs text-muted-foreground">
              <p className="font-semibold text-foreground">{calendarDate ? `No booked 1:1s on ${calendarDate}.` : 'No upcoming 1:1s yet.'}</p>
              {calendarDate && availabilityOnSelectedDay.length > 0
                ? <p className="mt-1">{availabilityOnSelectedDay.length} bookable {availabilityOnSelectedDay.length === 1 ? 'slot is' : 'slots are'} open on this day.</p>
                : <p className="mt-1">{calendarDate ? 'Add a time beside the calendar to open this day for booking.' : 'Select a day in the calendar to add a time to it.'}</p>}
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleMeetings.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40">
                  <div className="w-9 h-9 bg-brand-100 dark:bg-brand-500/20 rounded-full flex items-center justify-center shrink-0">
                    <span className="text-brand-700 dark:text-brand-300 text-xs font-bold">{m.mentee?.firstName?.[0]}{m.mentee?.lastName?.[0]}</span>
                  </div>
                  <div className="min-w-40 flex-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{m.mentee?.firstName} {m.mentee?.lastName}</p>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      <Clock className="w-3 h-3 text-slate-400" />{formatMeeting(m.startsAt, m.day, m.time)} · {m.durationMins}m
                    </div>
                    {m.agenda && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{m.agenda}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 w-full">
                    <button onClick={() => markDone(m.id)} disabled={busyId === m.id || historical} title={historical ? HISTORICAL_TITLE : undefined} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-100 transition-colors disabled:opacity-50">
                      <Check className="w-3.5 h-3.5" />Mark done
                    </button>
                    <button onClick={() => { setCancelReason(''); setCancelFor({ id: m.id, who: `${m.mentee?.firstName ?? ''} ${m.mentee?.lastName ?? ''}`.trim() || 'your mentee' }); }} disabled={busyId === m.id || historical} title={historical ? HISTORICAL_TITLE : undefined} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 text-xs font-semibold hover:border-red-300 hover:text-red-600 transition-colors disabled:opacity-50">
                      <X className="w-3.5 h-3.5" />Cancel
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>


      {/* Recurring weekly hours — the primary way to set availability. */}
      <RecurringHoursEditor onSaved={refetch} reloadKey={rulesVersion} />

      <section className="bg-card rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-xs">
        <div>
          <h3 className="text-slate-900 dark:text-slate-100 font-semibold flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-brand-600 dark:text-brand-400" />
            One-off slots
          </h3>
          {/* The form that used to live here asked for a date the mentor had
              just clicked in the calendar. It is up there now, next to the
              day. This is the list of what came out of it. */}
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Single extra times outside your weekly hours. Add one by picking a day in the calendar above.
          </p>
        </div>
        {oneOffSlots.length === 0 ? <p className="text-xs text-muted-foreground">No one-off slots published. Weekly-hour slots appear in the calendar above.</p> : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {oneOffSlots.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 p-3 rounded-xl border border-border bg-muted/40">
                <div>
                  <p className="text-xs font-semibold text-foreground">{formatMeeting(s.startsAt, s.day, s.time)}</p>
                  <p className="text-[11px] text-muted-foreground">{s.durationMins} min</p>
                </div>
                {s.taken ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
                    <User className="w-3 h-3" />{s.bookedBy ? s.bookedBy.firstName : 'Booked'}
                  </span>
                ) : (
                  <button onClick={() => removeSlot(s.id)} disabled={busyId === s.id || historical} title={historical ? HISTORICAL_TITLE : undefined} className="text-slate-400 hover:text-red-500 transition-colors p-1 disabled:opacity-50">
                    {busyId === s.id ? <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-600" /> : <Trash2 className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>


      <Drawer
        open={!!cancelFor}
        onClose={() => setCancelFor(null)}
        title="Cancel this 1:1"
        subtitle={cancelFor ? `with ${cancelFor.who}` : undefined}
        footer={
          <>
            <button onClick={() => setCancelFor(null)} className="px-4 py-2 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-sm font-medium hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">Keep meeting</button>
            <button onClick={confirmCancel} disabled={busyId === cancelFor?.id} className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50 transition-all">
              {busyId === cancelFor?.id ? <Loader2 className="w-4 h-4 animate-spin text-brand-600" /> : <X className="w-4 h-4" />}Cancel 1:1
            </button>
          </>
        }
      >
        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Reason <span className="text-slate-400 font-normal">(shared with the mentee)</span></label>
        <textarea
          value={cancelReason}
          onChange={(e) => setCancelReason(e.target.value)}
          rows={4}
          maxLength={1000}
          placeholder="e.g. Something urgent came up - let's rebook for later this week."
          className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 p-3 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none"
        />
        <p className="mt-2 text-xs text-slate-400 dark:text-slate-500">A short reason helps your mentee understand and rebook. The slot is freed so they can book again.</p>
      </Drawer>
    </div>
  );
}

// ───────────────────────── Page ─────────────────────────
const TABS = [
  { key: 'templates', label: 'Templates', icon: LayoutGrid },
  { key: 'fill', label: 'Fill schedules', icon: Route },
  { key: 'meals', label: 'Talks with meals', icon: ListVideo },
  { key: 'availability', label: 'Calendar & 1:1s', icon: CalendarClock },
] as const;

export default function MentorSchedules() {
  const [tab, setTab] = useState<'templates' | 'fill' | 'meals' | 'availability'>('availability');
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 tracking-tight mb-1">Schedules</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">Shape the day with reusable templates, fill each mentee&apos;s slots, and publish your 1:1 times.</p>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800 pb-px">
        {TABS.map((t) => {
          const isActive = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition-all inline-flex items-center gap-2 rounded-t-xl ${
                isActive
                  ? 'border-brand-600 text-brand-700 dark:text-brand-400 bg-brand-50/50 dark:bg-brand-500/10 font-semibold'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <t.icon className={`w-4 h-4 ${isActive ? 'text-brand-600 dark:text-brand-400' : 'text-slate-400'}`} />
              {t.label}
            </button>
          );
        })}
      </div>
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'fill' && <FillTab />}
      {tab === 'meals' && <MealTalksTab />}
      {tab === 'availability' && <AvailabilityTab />}
    </div>
  );
}
