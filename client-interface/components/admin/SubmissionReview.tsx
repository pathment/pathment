'use client';

import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Check, ChevronDown, Clock, Download, ExternalLink, Loader2, Minus, PenLine, Sparkles, X } from 'lucide-react';
import { CodeEditor } from '@/components/shared/CodeEditor';
import { QuestionText } from '@/components/shared/QuestionText';
import { ProctorSummary } from '@/components/proctoring/ProctorSummary';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { applicationApi } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { AUTO_MARKED, markingSummary, markOf, type GivenAnswer, type MarkedQuestion, type MarkState } from '@/lib/assessments/marking';
import { promptPlain } from '@/lib/assessments/prompt';
import { TYPED_REASON_TEXT, type TypedReason } from '@/lib/assessments/recorded';

export interface ReviewAssessment { proctored?: boolean; questions?: MarkedQuestion[] }
export interface ReviewSubmission {
  id: string;
  status: string;
  answers?: Record<string, GivenAnswer> | null;
  autoScore?: number | string | null;
  totalScore?: number | string | null;
  maxScore?: number | string | null;
  submissionCount?: number;
  startedAt?: string | null;
  submittedAt?: string | null;
  aiDraft?: { overall?: number | null; summary?: string; perQuestion?: Record<string, { suggestedPoints?: number; note?: string }> } | null;
  proctor?: Parameters<typeof ProctorSummary>[0]['proctor'] | null;
}

/** 10, 7.5: never "10.00". */
const num = (v: unknown) => String(Math.round((Number(v) || 0) * 100) / 100);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const MARK: Record<MarkState, { icon: ReactNode; badge: string; label: string }> = {
  right: { icon: <Check className="h-4 w-4" />, badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300', label: 'Correct' },
  wrong: { icon: <X className="h-4 w-4" />, badge: 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300', label: 'Wrong' },
  review: { icon: <PenLine className="h-3.5 w-3.5" />, badge: 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200', label: 'To review' },
  blank: { icon: <Minus className="h-4 w-4" />, badge: 'bg-slate-100 text-slate-500 dark:bg-white/10', label: 'No answer' },
};

function Tile({ label, value, of, note }: { label: string; value: string; of?: string; note: string }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3.5 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900">{value}{of && <span className="text-sm font-normal text-slate-400"> / {of}</span>}</p>
      <p className="mt-0.5 text-xs text-slate-500">{note}</p>
    </div>
  );
}

/** Every option, with what they picked and which was right. */
function Choices({ q, a }: { q: MarkedQuestion; a: GivenAnswer }) {
  const options = q.options?.length ? q.options : q.type === 'true_false' ? [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }] : [];
  const key = q.correctOptionIds || [];
  return (
    <ul className="space-y-1.5">
      {options.map((o) => {
        const picked = !!a.optionIds?.includes(o.id);
        const right = key.includes(o.id);
        const tone = right ? 'border-emerald-300 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-500/10'
          : picked ? 'border-rose-300 bg-rose-50/70 dark:border-rose-500/40 dark:bg-rose-500/10' : 'border-slate-200';
        return (
          <li key={o.id} className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm ${tone}`}>
            <span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center ${right ? 'text-emerald-600' : picked ? 'text-rose-600' : 'text-transparent'}`}>
              {right ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
            </span>
            <span className={`min-w-0 flex-1 break-words ${picked || right ? 'text-slate-900' : 'text-slate-500'}`}>{o.label}</span>
            {(picked || right) && <span className={`shrink-0 text-xs font-medium ${right ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>{picked ? 'Their answer' : 'Correct answer'}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function Answer({ q, a }: { q: MarkedQuestion; a: GivenAnswer }) {
  if (AUTO_MARKED.includes(q.type)) return <Choices q={q} a={a} />;
  const text = 'whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm leading-relaxed text-slate-800 dark:bg-white/5';
  if (a.videoUrl) {
    return (
      <div className="space-y-2">
        {q.type === 'audio'
          ? <audio controls preload="metadata" src={a.videoUrl} className="w-full" />
          : <video controls playsInline preload="metadata" src={a.videoUrl} className="max-h-72 w-full rounded-lg bg-black" />}
        {a.transcript && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-slate-600 hover:text-slate-900">Live captions</summary>
            <p className={`mt-1.5 ${text}`}>{a.transcript}</p>
          </details>
        )}
      </div>
    );
  }
  if (q.type === 'code' && a.text?.trim()) {
    return (
      <div className="overflow-hidden rounded-lg border border-slate-800">
        <CodeEditor value={a.text} language={String(q.config?.codeLanguage || 'javascript')} readOnly minHeight="60px" maxHeight="320px" />
      </div>
    );
  }
  if (a.text?.trim()) {
    const recorded = q.type === 'video' || q.type === 'audio';
    const why = a.typedReason && TYPED_REASON_TEXT[a.typedReason as TypedReason];
    return (
      <div className="space-y-2">
        {recorded && <p className="text-xs font-medium text-amber-800 dark:text-amber-200">Typed instead of {q.type === 'audio' ? 'recorded' : 'filmed'}{why ? `: ${why}` : ''}</p>}
        <p className={text}>{a.text}</p>
      </div>
    );
  }
  const link = 'inline-flex max-w-full items-center gap-1.5 break-all text-sm font-medium text-brand-600 hover:underline';
  if (a.fileUrl) return <a href={a.fileUrl} target="_blank" rel="noreferrer" className={link}><Download className="h-4 w-4 shrink-0" />{a.fileName || 'Open the file'}</a>;
  if (a.link) return <a href={a.link} target="_blank" rel="noreferrer" className={link}><ExternalLink className="h-4 w-4 shrink-0" />{a.link}</a>;
  return <p className="text-sm text-slate-500">{q.type === 'audio' ? 'No recording was made.' : q.type === 'video' ? 'No video was made.' : 'Nothing was written.'}</p>;
}

/** One applicant's assessment, read and scored by staff. */
export function SubmissionReview({ assessment, submission, onChanged }: { assessment: ReviewAssessment; submission: ReviewSubmission; onChanged?: () => void }) {
  const confirm = useConfirm();
  const [deleting, setDeleting] = useState(false);
  const [total, setTotal] = useState(submission.totalScore != null ? num(submission.totalScore) : '');
  // Applying the AI's scores changes the saved total under this box.
  const [savedTotal, setSavedTotal] = useState(submission.totalScore);
  if (savedTotal !== submission.totalScore) { setSavedTotal(submission.totalScore); setTotal(submission.totalScore != null ? num(submission.totalScore) : ''); }
  const [busy, setBusy] = useState<'save' | 'ai' | 'apply' | null>(null);

  const questions = [...(assessment.questions || [])].sort((a, b) => a.position - b.position);
  const answers = submission.answers || {};
  const sum = markingSummary(questions, answers);
  const marks = new Map(questions.map((q) => [q.id, markOf(q, answers[q.id])]));
  const running = submission.status === 'in_progress';
  const auto = Number(submission.autoScore) || 0;
  const max = Number(submission.maxScore) || sum.autoMax + sum.reviewMax;
  const ai = submission.aiDraft || null;
  const hasAi = !!(ai?.perQuestion && Object.keys(ai.perQuestion).length);
  const wrong = questions.filter((q) => marks.get(q.id) === 'wrong').length;

  const [show, setShow] = useState<'all' | MarkState>('all');
  // Open to begin with: what a person has to read. The rest is a line each.
  const [open, setOpen] = useState<Set<string>>(() => new Set(questions.filter((q) => marks.get(q.id) === 'review').map((q) => q.id)));
  const toggle = (id: string) => setOpen((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  const shown = questions.map((q, i) => ({ q, n: i + 1 })).filter(({ q }) => show === 'all' || marks.get(q.id) === show);
  const allOpen = shown.length > 0 && shown.every(({ q }) => open.has(q.id));
  const sectionOf = (q: MarkedQuestion) => (typeof q.config?.section === 'string' ? q.config.section : '');

  const minutes = submission.startedAt && submission.submittedAt && !running
    ? Math.max(1, Math.round((new Date(submission.submittedAt).getTime() - new Date(submission.startedAt).getTime()) / 60000)) : null;

  const act = async (kind: 'save' | 'ai' | 'apply', run: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(kind);
    try { await run(); toast.success(done); onChanged?.(); } catch (e) { toast.error(extractApiErrorMessage(e, failed)); } finally { setBusy(null); }
  };
  const score = Number(total);
  const scoreError = total !== '' && (!Number.isFinite(score) || score < 0 || (max > 0 && score > max)) ? `Enter a score from 0 to ${num(max)}` : null;

  const deletePictures = async () => {
    const ok = await confirm({
      title: 'Delete proctoring images?',
      description: 'This permanently removes every camera and screen picture from this assessment. The record of what happened is kept.',
      confirmLabel: 'Delete images',
      variant: 'danger',
    });
    if (!ok) return;
    setDeleting(true);
    try {
      const res = await applicationApi.deleteAssessmentSnapshots(submission.id);
      toast.success(`Deleted ${res.deleted} image${res.deleted === 1 ? '' : 's'}`);
      onChanged?.();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not delete the images')); } finally { setDeleting(false); }
  };

  const filters: { key: 'all' | MarkState; label: string; count: number }[] = [
    { key: 'all', label: 'All', count: questions.length },
    { key: 'review', label: 'To review', count: [...marks.values()].filter((m) => m === 'review').length },
    { key: 'wrong', label: 'Wrong', count: wrong },
    { key: 'right', label: 'Correct', count: sum.right },
    { key: 'blank', label: 'No answer', count: sum.blankCount },
  ];

  return (
    <section aria-label="Assessment submission" className="space-y-4">
      <div className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-900">Assessment submission</h3>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${submission.totalScore != null ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>
            {running ? 'Still answering' : submission.totalScore != null ? 'Scored' : 'Waiting for a score'}
          </span>
        </div>
        {(submission.startedAt || submission.submittedAt) && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
            <Clock className="h-3.5 w-3.5" />
            <span>{!running && submission.submittedAt ? `Submitted ${when(submission.submittedAt)}` : `Started ${when(submission.startedAt!)}`}</span>
            {minutes !== null && <span title={`Started ${when(submission.startedAt!)}`}>· took {minutes} min</span>}
            {(submission.submissionCount ?? 1) > 1 && <span>· final version, updated {submission.submissionCount} times</span>}
          </p>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <Tile label="Marked automatically" value={num(auto)} of={num(sum.autoMax)} note={`${sum.right} of ${sum.autoCount} correct`} />
          <Tile label="Points you give" value={num(sum.reviewMax)} note={sum.reviewCount ? `${sum.reviewCount} answer${sum.reviewCount === 1 ? '' : 's'} to read` : 'Nothing to read'} />
          <Tile label="Final score" value={submission.totalScore != null ? num(submission.totalScore) : 'Not yet'} of={submission.totalScore != null ? num(max) : undefined} note={submission.totalScore != null ? 'Saved' : `Out of ${num(max)}`} />
        </div>
        {ai && ai.overall != null && (
          <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50 px-3.5 py-2.5 dark:border-violet-500/30 dark:bg-violet-500/10">
            <p className="inline-flex items-center gap-1.5 text-sm font-medium text-violet-800 dark:text-violet-200"><Sparkles className="h-4 w-4" />AI overall fit: {ai.overall}/100</p>
            {ai.summary && <p className="mt-0.5 text-sm text-violet-800/80 dark:text-violet-200/80">{ai.summary}</p>}
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2.5 dark:bg-white/5">
          <div role="group" aria-label="Show questions" className="flex flex-wrap gap-1.5">
            {filters.filter((f) => f.key === 'all' || f.count > 0).map((f) => (
              <button key={f.key} type="button" aria-pressed={show === f.key} onClick={() => setShow(f.key)}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium ${show === f.key ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-card text-slate-600 hover:border-slate-300'}`}>
                {f.label} <span className="tabular-nums opacity-75">{f.count}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setOpen(allOpen ? new Set() : new Set(shown.map(({ q }) => q.id)))} className="text-xs font-medium text-brand-600 hover:text-brand-700">
            {allOpen ? 'Close all' : 'Open all'}
          </button>
        </div>
        <ol>
          {shown.map(({ q, n }, i) => {
            const mark = marks.get(q.id)!;
            const m = MARK[mark];
            const isOpen = open.has(q.id);
            const per = ai?.perQuestion?.[q.id];
            const section = sectionOf(q);
            const points = num(q.points);
            return (
              <li key={q.id} className="border-b border-slate-100 last:border-b-0">
                {section && section !== (i > 0 ? sectionOf(shown[i - 1].q) : '') && (
                  <p className="bg-slate-50/60 px-4 py-1.5 text-xs font-semibold text-slate-500 dark:bg-white/5">{section}</p>
                )}
                <button type="button" onClick={() => toggle(q.id)} aria-expanded={isOpen}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 dark:hover:bg-white/5">
                  <span title={m.label} className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${m.badge}`}>{m.icon}<span className="sr-only">{m.label}</span></span>
                  <span className={`min-w-0 flex-1 text-sm text-slate-800 ${isOpen ? 'font-medium' : 'truncate'}`}>
                    {isOpen ? `Question ${n}` : <><span className="mr-1 text-slate-400 tabular-nums">{n}.</span>{promptPlain(q.prompt)}</>}
                  </span>
                  {per && <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700 dark:bg-violet-500/20 dark:text-violet-200">AI {num(per.suggestedPoints)}/{points}</span>}
                  <span className="shrink-0 text-xs tabular-nums text-slate-500">
                    {mark === 'review' ? `${points} pts` : `${mark === 'right' ? points : 0}/${points}`}
                  </span>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                </button>
                {isOpen && (
                  <div className="space-y-3 px-4 pb-4 pl-14">
                    <QuestionText prompt={q.prompt} />
                    <div>
                      {!AUTO_MARKED.includes(q.type) && <p className="mb-1.5 text-xs font-semibold text-slate-500">Their answer</p>}
                      <Answer q={q} a={answers[q.id] || {}} />
                    </div>
                    {per?.note && <p className="rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-800 dark:bg-violet-500/10 dark:text-violet-200"><span className="font-medium">AI note:</span> {per.note}</p>}
                    {q.rubric && (
                      <details>
                        <summary className="cursor-pointer text-xs font-medium text-brand-600 hover:text-brand-700">How to mark this</summary>
                        <p className="mt-1.5 whitespace-pre-wrap break-words rounded-lg border border-slate-200 px-3.5 py-3 text-sm leading-relaxed text-slate-600">{q.rubric}</p>
                      </details>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      {assessment.proctored && submission.proctor && (
        <ProctorSummary proctor={submission.proctor} screenRequired submitted={!running} canDelete={!running} deleting={deleting} onDelete={deletePictures} />
      )}

      {!running && (
        <div className="rounded-xl border border-slate-200 p-4">
          <label htmlFor={`score-${submission.id}`} className="block text-sm font-medium text-slate-900">Final score</label>
          <p className="mt-0.5 text-xs text-slate-500">{num(auto)} marked automatically, plus up to {num(sum.reviewMax)} you give for the answers you read.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <input id={`score-${submission.id}`} type="number" min={0} max={max || undefined} step="0.5" value={total} onChange={(e) => setTotal(e.target.value)} aria-invalid={!!scoreError}
                className={`w-24 rounded-lg border bg-card px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-500 ${scoreError ? 'border-rose-400' : 'border-slate-200'}`} />
              <span className="text-sm text-slate-500">/ {num(max)}</span>
            </div>
            <button type="button" disabled={busy !== null || total === '' || !!scoreError}
              onClick={() => void act('save', () => applicationApi.gradeSubmission(submission.id, { totalScore: score }), 'Score saved', 'Could not save the score')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
              {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin text-white" />}Save score
            </button>
            {sum.reviewMax > 0 && (
              <button type="button" disabled={busy !== null}
                onClick={() => void act('ai', () => applicationApi.aiGradeSubmission(submission.id), 'AI scored. Review the suggestions.', 'AI scoring failed')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-card px-4 py-2 text-sm font-medium text-slate-700 hover:border-slate-300 disabled:opacity-50">
                {busy === 'ai' ? <Loader2 className="h-4 w-4 animate-spin text-brand-600" /> : <Sparkles className="h-4 w-4 text-violet-600" />}{hasAi ? 'Score with AI again' : 'Suggest scores with AI'}
              </button>
            )}
            {hasAi && (
              <button type="button" disabled={busy !== null}
                onClick={() => void act('apply', () => applicationApi.applyAi(submission.id), 'AI scores applied', 'Could not apply the AI scores')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-4 py-2 text-sm font-medium text-violet-800 hover:bg-violet-100 disabled:opacity-50 dark:bg-violet-500/10 dark:text-violet-200">
                {busy === 'apply' ? <Loader2 className="h-4 w-4 animate-spin text-brand-600" /> : <Check className="h-4 w-4" />}Use the AI scores
              </button>
            )}
          </div>
          {scoreError && <p role="alert" className="mt-1.5 text-xs text-rose-600">{scoreError}</p>}
        </div>
      )}
    </section>
  );
}
