'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Code2, Eye, FileJson, GripVertical, Layers, Link2, Loader2, Mic, MonitorPlay, Plus, Save, Timer, Trash2, Video } from 'lucide-react';
import { toast } from 'sonner';

import { assessmentApi, type Assessment, type AssessmentQuestionType } from '@/lib/services/assessment-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Drawer } from '@/components/shared/Drawer';
import { RubricField } from '@/components/admin/RubricField';
import { AssessmentJsonPanel } from '@/components/admin/AssessmentJsonPanel';
import { AssessmentPreview } from '@/components/admin/AssessmentPreview';
import { AssessmentSharePanel, type PreviewShareState } from '@/components/admin/AssessmentSharePanel';
import type { AssessmentJson } from '@/lib/utils/assessment-json';
import { useConfirm } from '@/lib/context/ConfirmContext';

interface Option { id: string; label: string }
interface QuestionDraft {
  id: string;
  type: AssessmentQuestionType;
  prompt: string;
  required: boolean;
  points: number;
  options: Option[];
  correctOptionIds: string[];
  /** AI grading guidance for open-ended answers. */
  rubric: string;
  config: Record<string, unknown>;
}

const TYPE_LABELS: Record<AssessmentQuestionType, string> = {
  mcq: 'Multiple choice (one answer)',
  multi_select: 'Multiple choice (many answers)',
  short_text: 'Short text',
  long_text: 'Long text',
  file_upload: 'File upload',
  external_link: 'External link',
  true_false: 'True / false',
  code: 'Code',
  video: 'Video answer',
  audio: 'Audio answer',
};
const AUTO_GRADED: AssessmentQuestionType[] = ['mcq', 'multi_select', 'true_false'];
// Types the AI can read + score — these get a rubric box (a recording is read from its captions).
const AI_GRADABLE: AssessmentQuestionType[] = ['short_text', 'long_text', 'code', 'video', 'audio'];
const TRUE_FALSE = [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }];
/** How long one video answer may run (the server caps it at 5 minutes). */
const RECORDING_CHOICES = [60, 120, 180, 300];

const newId = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `id_${Math.random().toString(36).slice(2)}`;

/**
 * AssessmentDrawer — create OR edit an assessment (meta + question builder) in a
 * side drawer, so you never have to leave the page you're on (Intake, the
 * Assessments list, …). Pass `assessmentId` to edit; omit it to create. On save
 * it creates-if-needed → saves questions → applies meta/status (questions first
 * so a publish isn't rejected for being empty), then calls `onSaved` with the
 * fresh assessment.
 */
export function AssessmentDrawer({
  open, assessmentId, onClose, onSaved, onDeleted, zClass,
}: {
  open: boolean;
  assessmentId?: string | null;
  onClose: () => void;
  onSaved?: (a: Assessment) => void;
  onDeleted?: (id: string) => void;
  /** Raise it above a drawer it was opened from (e.g. admissions settings). */
  zClass?: string;
}) {
  const editing = Boolean(assessmentId);
  const confirm = useConfirm();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [meta, setMeta] = useState({ title: '', description: '', instructions: '', status: 'draft', passingScore: '' as string | number, timeLimitMins: '' as string | number, aiRubric: '', enforceTimeLimit: false, proctored: false });
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [share, setShare] = useState<PreviewShareState>({ enabled: false, token: null });

  const reset = useCallback(() => {
    setMeta({ title: '', description: '', instructions: '', status: 'draft', passingScore: '', timeLimitMins: '', aiRubric: '', enforceTimeLimit: false, proctored: false });
    setQuestions([]);
    setJsonOpen(false);
    setPreviewOpen(false);
    setShareOpen(false);
    setShare({ enabled: false, token: null });
  }, []);

  // Load when editing; reset to blank when creating. Runs each time it opens.
  useEffect(() => {
    if (!open) return;
    if (!assessmentId) { reset(); return; }
    setLoading(true);
    assessmentApi.get(assessmentId)
      .then((a) => {
        setMeta({
          title: a.title || '', description: a.description || '', instructions: a.instructions || '',
          status: a.status || 'draft', passingScore: a.passingScore ?? '', timeLimitMins: a.timeLimitMins ?? '',
          aiRubric: a.aiRubric ?? '',
          enforceTimeLimit: !!a.enforceTimeLimit, proctored: !!a.proctored,
        });
        setShare({ enabled: !!a.previewShareEnabled, token: a.previewShareToken ?? null });
        setQuestions((a.questions || []).map((q) => ({
          id: q.id || newId(), type: q.type, prompt: q.prompt, required: q.required !== false,
          points: q.points || 0, options: (q.options || []).map((o) => ({ id: o.id || newId(), label: o.label })),
          correctOptionIds: q.correctOptionIds || [], rubric: q.rubric ?? '', config: q.config || {},
        })));
      })
      .catch(() => toast.error('Could not load this assessment'))
      .finally(() => setLoading(false));
  }, [open, assessmentId, reset]);

  const addQuestion = (type: AssessmentQuestionType) => {
    const base: QuestionDraft = { id: newId(), type, prompt: '', required: true, points: AUTO_GRADED.includes(type) ? 10 : 0, options: [], correctOptionIds: [], rubric: '', config: {} };
    if (type === 'true_false') base.options = TRUE_FALSE;
    else if (AUTO_GRADED.includes(type)) base.options = [{ id: newId(), label: '' }, { id: newId(), label: '' }];
    if (type === 'video' || type === 'audio') { base.config = { maxRecordingSeconds: 120 }; base.points = 10; }
    if (type === 'code') { base.config = { codeLanguage: 'javascript', starterCode: '' }; base.points = 10; }
    // A new question joins the section the last one is in.
    setQuestions((prev) => {
      const section = prev.length ? prev[prev.length - 1].config?.section : undefined;
      return [...prev, typeof section === 'string' && section ? { ...base, config: { ...base.config, section } } : base];
    });
  };
  const patchQuestion = (qid: string, patch: Partial<QuestionDraft>) =>
    setQuestions((prev) => prev.map((q) => (q.id === qid ? { ...q, ...patch } : q)));
  const removeQuestion = (qid: string) => setQuestions((prev) => prev.filter((q) => q.id !== qid));
  const move = (idx: number, dir: -1 | 1) => setQuestions((prev) => {
    const next = [...prev]; const j = idx + dir;
    if (j < 0 || j >= next.length) return prev;
    [next[idx], next[j]] = [next[j], next[idx]]; return next;
  });

  const validate = (): boolean => {
    if (!meta.title.trim()) { toast.error('Title is required'); return false; }
    if (meta.status === 'published' && questions.length === 0) { toast.error('Add at least one question before publishing'); return false; }
    if (meta.passingScore !== '' && (!Number.isFinite(Number(meta.passingScore)) || Number(meta.passingScore) < 0)) { toast.error('Passing score must be a number ≥ 0'); return false; }
    if (meta.timeLimitMins !== '' && (!Number.isInteger(Number(meta.timeLimitMins)) || Number(meta.timeLimitMins) < 1)) { toast.error('Time limit must be a whole number of minutes ≥ 1'); return false; }
    if (meta.enforceTimeLimit && meta.timeLimitMins === '') { toast.error('Set a time limit to enforce it'); return false; }
    for (const q of questions) {
      if (!q.prompt.trim()) { toast.error('Every question needs a prompt'); return false; }
      if (!Number.isFinite(Number(q.points)) || Number(q.points) < 0) { toast.error('Question points must be a number ≥ 0'); return false; }
      if (AUTO_GRADED.includes(q.type)) {
        if (q.type !== 'true_false' && q.options.filter((o) => o.label.trim()).length < 2) { toast.error('Choice questions need at least 2 options'); return false; }
        if (q.correctOptionIds.length === 0) { toast.error('Mark the correct answer for each choice question'); return false; }
      }
    }
    return true;
  };

  const save = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      let targetId = assessmentId || null;
      const metaPayload = {
        title: meta.title.trim(),
        description: meta.description.trim() || undefined,
        instructions: meta.instructions.trim() || undefined,
        passingScore: meta.passingScore === '' ? null : Number(meta.passingScore),
        timeLimitMins: meta.timeLimitMins === '' ? null : Number(meta.timeLimitMins),
        aiRubric: meta.aiRubric.trim() || null,
        enforceTimeLimit: meta.enforceTimeLimit,
        proctored: meta.proctored,
      };
      if (!targetId) {
        const created = await assessmentApi.create(metaPayload); // server forces draft
        targetId = created.id;
      }
      // Questions first, so flipping status to 'published' isn't rejected as empty.
      await assessmentApi.setQuestions(targetId, questions.map((q) => ({
        type: q.type, prompt: q.prompt.trim(), required: q.required, points: q.points,
        options: q.type === 'true_false' ? TRUE_FALSE : AUTO_GRADED.includes(q.type) ? q.options.filter((o) => o.label.trim()) : [],
        correctOptionIds: q.correctOptionIds,
        rubric: AI_GRADABLE.includes(q.type) ? q.rubric.trim() || null : null,
        config: q.config,
      })));
      const saved = await assessmentApi.update(targetId, { ...metaPayload, status: meta.status as Assessment['status'] });
      toast.success(editing ? 'Assessment saved' : 'Assessment created');
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!assessmentId) return;
    if (!(await confirm({ title: 'Delete this assessment?', description: 'This cannot be undone.', variant: 'danger', confirmLabel: 'Delete' }))) return;
    try {
      await assessmentApi.remove(assessmentId);
      toast.success('Assessment deleted');
      onDeleted?.(assessmentId);
      onClose();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not delete'));
    }
  };

  const totalPoints = questions.reduce((s, q) => s + (q.points || 0), 0);
  const autoPoints = questions.filter((q) => AUTO_GRADED.includes(q.type)).reduce((s, q) => s + (q.points || 0), 0);

  /** What is in the editor now, in the import/export shape (also what the preview shows). */
  const toJson = (): AssessmentJson => ({
    assessment: {
      title: meta.title.trim(),
      description: meta.description,
      instructions: meta.instructions,
      passingScore: meta.passingScore === '' ? null : Number(meta.passingScore),
      timeLimitMins: meta.timeLimitMins === '' ? null : Number(meta.timeLimitMins),
      enforceTimeLimit: meta.enforceTimeLimit,
      proctored: meta.proctored,
      aiRubric: meta.aiRubric,
    },
    questions: questions.map((q) => ({
      type: q.type, prompt: q.prompt, required: q.required, points: q.points,
      options: q.type === 'true_false' ? TRUE_FALSE : q.options,
      correctOptionIds: q.correctOptionIds, rubric: q.rubric, config: q.config,
    })),
  });

  const loadJson = async (data: AssessmentJson): Promise<boolean> => {
    if (questions.length > 0 && !(await confirm({
      title: 'Replace what is in the editor?',
      description: `The ${questions.length} question${questions.length === 1 ? '' : 's'} here and the settings above will be replaced by the JSON. Nothing is saved until you press Save.`,
      confirmLabel: 'Replace',
    }))) return false;
    const m = data.assessment;
    setMeta((prev) => ({
      ...prev,
      title: m.title || prev.title,
      description: m.description || '',
      instructions: m.instructions || '',
      passingScore: m.passingScore ?? '',
      timeLimitMins: m.timeLimitMins ?? '',
      aiRubric: m.aiRubric || '',
      enforceTimeLimit: !!m.enforceTimeLimit,
      proctored: !!m.proctored,
    }));
    setQuestions(data.questions.map((q) => ({ ...q, id: newId() })));
    return true;
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width="lg"
      {...(zClass ? { zClass } : {})}
      title={editing ? 'Edit assessment' : 'New assessment'}
      subtitle={editing ? 'Changes apply wherever this assessment is used.' : 'Build it here. No need to leave this page.'}
      headerMeta={
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setPreviewOpen(true)} disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-brand-300 text-brand-700 text-sm font-medium hover:bg-brand-50 dark:hover:bg-brand-500/10 disabled:opacity-50">
            <MonitorPlay className="w-4 h-4" />Preview
          </button>
          <button type="button" onClick={() => setJsonOpen((v) => !v)} disabled={loading} aria-pressed={jsonOpen}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-medium disabled:opacity-50 ${jsonOpen ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-500/15' : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
            <FileJson className="w-4 h-4" />Import / export JSON
          </button>
          <button type="button" onClick={() => setShareOpen((v) => !v)} disabled={loading} aria-pressed={shareOpen}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-medium disabled:opacity-50 ${shareOpen ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-500/15' : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
            <Link2 className="w-4 h-4" />Share
            {share.enabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-label="Link is on" />}
          </button>
        </div>
      }
      footer={
        <>
          {editing && <button onClick={remove} className="px-3 py-2 rounded-xl border border-slate-200 text-rose-600 text-sm hover:bg-rose-50">Delete</button>}
          <button onClick={onClose} className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-sm hover:bg-slate-50">Cancel</button>
          <button onClick={save} disabled={saving || loading} className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}{editing ? 'Save' : 'Create'}
          </button>
        </>
      }
    >
      {loading ? (
        <div className="flex justify-center py-16"><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></div>
      ) : (
        <div className="space-y-5">
          {shareOpen && <AssessmentSharePanel assessmentId={assessmentId} share={share} onChange={setShare} onClose={() => setShareOpen(false)} />}
          {jsonOpen && <AssessmentJsonPanel current={toJson} onLoad={loadJson} onClose={() => setJsonOpen(false)} />}
          {/* Meta */}
          <div className="space-y-3">
            <input value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} placeholder="Assessment title" className="w-full text-base font-semibold border-0 border-b border-slate-200 focus:border-brand-500 focus:outline-none bg-transparent pb-2 text-slate-900 dark:text-slate-700" />
            <textarea rows={2} value={meta.description} onChange={(e) => setMeta({ ...meta, description: e.target.value })} placeholder="Short description (shown to applicants)" className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card" />
            <textarea rows={2} value={meta.instructions} onChange={(e) => setMeta({ ...meta, instructions: e.target.value })} placeholder="Instructions (e.g. how it's graded, time expectations)" className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card" />
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Status</label>
                <select value={meta.status} onChange={(e) => setMeta({ ...meta, status: e.target.value })} className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
                  <option value="draft">Draft</option>
                  <option value="published">Published</option>
                  <option value="archived">Archived</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Pass score</label>
                <input type="number" min={0} value={meta.passingScore} onChange={(e) => setMeta({ ...meta, passingScore: e.target.value.replace(/^0+(?=\d)/, '') })} placeholder="-" className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Time (min)</label>
                <input type="number" min={1} value={meta.timeLimitMins} onChange={(e) => setMeta({ ...meta, timeLimitMins: e.target.value.replace(/^0+(?=\d)/, '') })} placeholder="-" className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
            </div>
            <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-700 p-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input type="checkbox" checked={meta.enforceTimeLimit} onChange={(e) => setMeta({ ...meta, enforceTimeLimit: e.target.checked })} className="mt-0.5 accent-brand-600" />
                <span className="text-sm text-slate-700"><Timer className="inline w-3.5 h-3.5 mr-1 text-brand-600" />Enforce the time limit
                  <span className="block text-xs text-slate-400">The clock starts when they begin, keeps running if they leave, and submits what they have at zero. One sitting.</span>
                </span>
              </label>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input type="checkbox" checked={meta.proctored} onChange={(e) => setMeta({ ...meta, proctored: e.target.checked })} className="mt-0.5 accent-brand-600" />
                <span className="text-sm text-slate-700"><Eye className="inline w-3.5 h-3.5 mr-1 text-brand-600" />Full proctoring
                  <span className="block text-xs text-slate-400">Entire screen shared the whole time, and the camera on if they have one; random snapshots of both; leaving the page warns them and is recorded. Needs a laptop or desktop. One sitting.</span>
                </span>
              </label>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 mb-1">
                AI scoring guide <span className="text-slate-400 font-normal">(what a strong candidate looks like)</span>
              </label>
              <RubricField
                value={meta.aiRubric}
                onChange={(v) => setMeta({ ...meta, aiRubric: v })}
                placeholder="e.g. Strong candidates have shipped a real project and can explain their choices."
                rows={3}
                tone="slate"
              />
              <p className="mt-1 text-xs text-slate-400">Used for the AI&apos;s overall fit score. Never shown to applicants.</p>
            </div>
            <p className="text-xs text-slate-400">{questions.length} question{questions.length === 1 ? '' : 's'} · {totalPoints} points ({autoPoints} auto-graded)</p>
          </div>

          {/* Questions */}
          <div className="space-y-3">
            {questions.map((q, idx) => (
              <QuestionCard key={q.id} q={q} idx={idx} isFirst={idx === 0} isLast={idx === questions.length - 1}
                onPatch={(patch) => patchQuestion(q.id, patch)} onRemove={() => removeQuestion(q.id)} onMove={(dir) => move(idx, dir)} newId={newId} />
            ))}
          </div>

          {/* Add question */}
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-3">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-700 mb-2 inline-flex items-center gap-1"><Plus className="w-4 h-4" /> Add a question</p>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(TYPE_LABELS) as AssessmentQuestionType[]).map((t) => (
                <button key={t} onClick={() => addQuestion(t)} className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-700 hover:border-brand-300 hover:bg-brand-50/40">{TYPE_LABELS[t]}</button>
              ))}
            </div>
          </div>
        </div>
      )}
      <AssessmentPreview
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        data={{ assessment: toJson().assessment, questions: questions.map((q) => ({ ...q, options: q.type === 'true_false' ? TRUE_FALSE : q.options })) }}
      />
    </Drawer>
  );
}

function QuestionCard({
  q, idx, isFirst, isLast, onPatch, onRemove, onMove, newId,
}: {
  q: QuestionDraft; idx: number; isFirst: boolean; isLast: boolean;
  onPatch: (patch: Partial<QuestionDraft>) => void; onRemove: () => void; onMove: (dir: -1 | 1) => void; newId: () => string;
}) {
  const isChoice = q.type === 'mcq' || q.type === 'multi_select';
  const setConfig = (patch: Record<string, unknown>) => onPatch({ config: { ...q.config, ...patch } });

  const setOptionLabel = (oid: string, label: string) =>
    onPatch({ options: q.options.map((o) => (o.id === oid ? { ...o, label } : o)) });
  const addOption = () => onPatch({ options: [...q.options, { id: newId(), label: '' }] });
  const removeOption = (oid: string) =>
    onPatch({ options: q.options.filter((o) => o.id !== oid), correctOptionIds: q.correctOptionIds.filter((c) => c !== oid) });
  const toggleCorrect = (oid: string) => {
    if (q.type === 'mcq') onPatch({ correctOptionIds: [oid] });
    else onPatch({ correctOptionIds: q.correctOptionIds.includes(oid) ? q.correctOptionIds.filter((c) => c !== oid) : [...q.correctOptionIds, oid] });
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-card p-5">
      <div className="flex items-start gap-3">
        <div className="flex flex-col items-center pt-1 text-slate-300">
          <GripVertical className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-brand-700 bg-brand-50 dark:bg-brand-500/15 rounded-full px-2.5 py-1">
              {TYPE_LABELS[q.type]}
            </span>
            <div className="flex items-center gap-1">
              <button onClick={() => onMove(-1)} disabled={isFirst} className="p-1.5 rounded-md hover:bg-slate-100 disabled:opacity-30"><ChevronUp className="w-4 h-4" /></button>
              <button onClick={() => onMove(1)} disabled={isLast} className="p-1.5 rounded-md hover:bg-slate-100 disabled:opacity-30"><ChevronDown className="w-4 h-4" /></button>
              <button onClick={onRemove} className="p-1.5 rounded-md hover:bg-rose-50 text-rose-500"><Trash2 className="w-4 h-4" /></button>
            </div>
          </div>

          <textarea
            rows={2}
            value={q.prompt}
            onChange={(e) => onPatch({ prompt: e.target.value })}
            placeholder={`Question ${idx + 1} prompt`}
            className="mt-3 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card"
          />

          <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Layers className="w-3.5 h-3.5 text-brand-600" />Section
            <input value={String(q.config.section || '')} onChange={(e) => setConfig({ section: e.target.value })} placeholder="e.g. Scenarios, MCQs, Interview" maxLength={80}
              className="w-56 border border-slate-200 rounded-lg px-2 py-1 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
            <span className="text-slate-400">Questions next to each other with the same section show under one heading.</span>
          </label>

          {q.type === 'true_false' && (
            <div className="mt-3">
              <p className="text-xs text-slate-500 mb-1.5">The correct answer:</p>
              <div className="flex gap-2">
                {TRUE_FALSE.map((o) => (
                  <button key={o.id} type="button" onClick={() => onPatch({ correctOptionIds: [o.id], options: TRUE_FALSE })}
                    className={`px-4 py-1.5 rounded-lg border text-sm font-medium ${q.correctOptionIds.includes(o.id) ? 'border-emerald-400 bg-emerald-50 text-emerald-700' : 'border-slate-200 text-slate-600 hover:border-slate-300'}`}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {(q.type === 'video' || q.type === 'audio') && (
            <label className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              {q.type === 'audio' ? <Mic className="w-3.5 h-3.5 text-brand-600" /> : <Video className="w-3.5 h-3.5 text-brand-600" />}Longest recording
              <select value={Number(q.config.maxRecordingSeconds) || 120} onChange={(e) => setConfig({ maxRecordingSeconds: Number(e.target.value) })}
                className="rounded-lg border border-slate-200 bg-card px-2 py-1 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500">
                {[...new Set([...RECORDING_CHOICES, Number(q.config.maxRecordingSeconds) || 120])].sort((x, y) => x - y)
                  .map((sec) => <option key={sec} value={sec}>{sec % 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} min` : `${sec / 60} min`}</option>)}
              </select>
              <span className="text-slate-400">{q.type === 'audio' ? 'They answer out loud, voice only; you listen and score it.' : 'They answer on camera; you watch it and score it.'}</span>
            </label>
          )}
          {(q.type === 'video' || q.type === 'audio') && (
            <label className="mt-2 flex items-start gap-2 text-xs text-slate-500">
              <input type="checkbox" className="mt-0.5 accent-brand-600" checked={q.config.allowTyped !== false}
                onChange={(e) => setConfig({ allowTyped: e.target.checked ? undefined : false })} />
              <span>
                Let them type the answer if their device has no {q.type === 'audio' ? 'microphone' : 'camera or microphone'}
                <span className="block text-slate-400">Recommended. You&apos;ll see that it was typed and why. Off: anyone who can&apos;t record can&apos;t take this assessment.</span>
              </span>
            </label>
          )}

          {q.type === 'code' && (
            <div className="mt-3 space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-500">
                <Code2 className="w-3.5 h-3.5 text-brand-600" />Language
                <input value={String(q.config.codeLanguage || '')} onChange={(e) => setConfig({ codeLanguage: e.target.value })} placeholder="javascript"
                  className="w-40 border border-slate-200 rounded-lg px-2 py-1 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </label>
              <textarea rows={3} value={String(q.config.starterCode || '')} onChange={(e) => setConfig({ starterCode: e.target.value })}
                placeholder="Starting code they see in the editor (optional)"
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card" />
            </div>
          )}

          {AI_GRADABLE.includes(q.type) && (
            <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 dark:bg-violet-500/10 p-3">
              <label className="block text-xs font-medium text-violet-800 mb-1">
                {q.type === 'code' ? 'Model solution / rubric' : 'Grading rubric'}: <span className="font-normal text-violet-600">{q.type === 'video' || q.type === 'audio' ? 'how to score the recording (the AI reads its captions)' : 'how the AI should score this answer'}</span>
              </label>
              <RubricField
                value={q.rubric}
                onChange={(v) => onPatch({ rubric: v })}
                placeholder="e.g. Full marks: names a specific project AND their own role. Partial: vague or team-only. Zero: no real project."
              />
              <p className="mt-1 text-[11px] text-violet-600">
                Scored out of this question&apos;s points. Leave blank to judge on relevance and clarity. Never shown to applicants.
              </p>
            </div>
          )}

          {isChoice && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-slate-500">Options - mark the correct one{q.type === 'multi_select' ? '(s)' : ''}.</p>
              {q.options.map((o) => (
                <div key={o.id} className="flex items-center gap-2">
                  <input
                    type={q.type === 'mcq' ? 'radio' : 'checkbox'}
                    checked={q.correctOptionIds.includes(o.id)}
                    onChange={() => toggleCorrect(o.id)}
                    className="accent-brand-600"
                    aria-label="Mark correct"
                  />
                  <input
                    value={o.label}
                    onChange={(e) => setOptionLabel(o.id, e.target.value)}
                    placeholder="Option label"
                    className="flex-1 border border-slate-200 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card"
                  />
                  <button onClick={() => removeOption(o.id)} className="p-1.5 rounded-md hover:bg-rose-50 text-rose-400"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
              <button onClick={addOption} className="text-sm text-brand-700 hover:text-brand-800 inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add option</button>
            </div>
          )}

          <div className="mt-4 flex items-center gap-4 text-sm">
            <label className="inline-flex items-center gap-2 text-slate-600">
              <input type="checkbox" checked={q.required} onChange={(e) => onPatch({ required: e.target.checked })} className="accent-brand-600" />
              Required
            </label>
            <label className="inline-flex items-center gap-2 text-slate-600">
              Points
              <input
                type="number"
                min={0}
                value={q.points}
                onChange={(e) => onPatch({ points: e.target.value === '' ? 0 : Math.max(0, parseInt(e.target.value, 10) || 0) })}
                className="w-20 border border-slate-200 rounded-lg px-2 py-1 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
            </label>
            {!AUTO_GRADED.includes(q.type) && <span className="text-xs text-slate-400">graded manually</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AssessmentDrawer;
