'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, CheckCircle2, Clock, Code2, Eye, KeyRound, ListChecks, Mic, Monitor, RotateCcw, Timer, Upload, Video, X,
} from 'lucide-react';

import { CodeEditor } from '@/components/shared/CodeEditor';
import { useScrollLock } from '@/lib/hooks/useScrollLock';
import type { AssessmentJson, AssessmentJsonQuestion } from '@/lib/utils/assessment-json';

type PreviewQuestion = AssessmentJsonQuestion & { id: string };
type Answer = { optionIds?: string[]; text?: string; link?: string };

const TRUE_FALSE = [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }];
const AUTO_GRADED = ['mcq', 'multi_select', 'true_false'];
const input = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card';
const mmss = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
const sectionOf = (q: { config?: Record<string, unknown> }) => (typeof q.config?.section === 'string' ? q.config.section.trim() : '');

/**
 * AssessmentPreview — the assessment the way an applicant will see it, opened
 * from the editor over everything else. It reads what is in the editor right now
 * (saved or not), so you can check a pasted paper before saving it.
 *
 * Answers are kept in this window only: nothing is sent, nothing is recorded,
 * the clock does not run. "Answer key" lays the correct options, points and
 * rubrics over the same page for a reviewer's read-through.
 *
 * `variant="page"` is the same paper as an ordinary page, for the shared
 * preview link people outside Pathment open. It has no answer key: what it is
 * given is the applicant's view, with no points, answers or rubrics in it.
 */
export function AssessmentPreview({
  open, onClose, data, variant = 'overlay',
}: {
  open: boolean;
  onClose: () => void;
  data: { assessment: AssessmentJson['assessment']; questions: PreviewQuestion[] };
  variant?: 'overlay' | 'page';
}) {
  const overlay = variant === 'overlay';
  useScrollLock(open && overlay);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (!open || !overlay) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, overlay, onClose]);

  const { assessment: a, questions } = data;
  const timed = !!(a.enforceTimeLimit && a.timeLimitMins);
  const hasVideo = questions.some((q) => q.type === 'video');
  const hasAudio = questions.some((q) => q.type === 'audio');
  const oneSitting = !!a.proctored || timed;
  const totalPoints = questions.reduce((s, q) => s + (q.points || 0), 0);

  // Sections in order, with how much of the paper each one is.
  const sections = useMemo(() => {
    const out: { name: string; firstId: string; count: number; points: number }[] = [];
    questions.forEach((q, i) => {
      const name = sectionOf(q);
      const prev = i > 0 ? sectionOf(questions[i - 1]) : null;
      if (i === 0 || name !== prev) out.push({ name: name || 'Questions', firstId: q.id, count: 0, points: 0 });
      out[out.length - 1].count += 1;
      out[out.length - 1].points += q.points || 0;
    });
    return out;
  }, [questions]);

  if (!open || typeof document === 'undefined') return null;

  const setAnswer = (id: string, patch: Answer) => setAnswers((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  const toggleOption = (q: PreviewQuestion, optionId: string) => {
    const current = answers[q.id]?.optionIds || [];
    if (q.type === 'multi_select') {
      setAnswer(q.id, { optionIds: current.includes(optionId) ? current.filter((o) => o !== optionId) : [...current, optionId] });
    } else setAnswer(q.id, { optionIds: [optionId] });
  };
  const isAnswered = (q: PreviewQuestion) => {
    const ans = answers[q.id];
    if (!ans) return false;
    if (AUTO_GRADED.includes(q.type)) return !!ans.optionIds?.length;
    if (q.type === 'external_link') return !!ans.link?.trim();
    if (q.type === 'code') return !!ans.text?.trim() && ans.text.trim() !== String(q.config?.starterCode || '').trim();
    return !!ans.text?.trim();
  };
  const answeredCount = questions.filter(isAnswered).length;
  // What the auto-graded part would score with the answers picked here.
  const autoScore = questions.reduce((s, q) => {
    if (!AUTO_GRADED.includes(q.type)) return s;
    const picked = [...(answers[q.id]?.optionIds || [])].sort().join(',');
    return picked && picked === [...q.correctOptionIds].sort().join(',') ? s + (q.points || 0) : s;
  }, 0);
  const autoMax = questions.filter((q) => AUTO_GRADED.includes(q.type)).reduce((s, q) => s + (q.points || 0), 0);

  const jump = (id: string) => document.getElementById(`pq-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const tree = (
    <div
      className={overlay ? 'fixed inset-0 z-[70] flex flex-col bg-slate-100 dark:bg-slate-950' : 'flex flex-col'}
      {...(overlay ? { role: 'dialog', 'aria-modal': true } : {})}
      aria-label="Assessment preview"
    >
      {/* Preview bar — not part of what applicants see. */}
      <div className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 bg-card px-4 sm:px-6 py-3">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 text-amber-800 px-2.5 py-1 text-xs font-semibold">
          <Eye className="w-3.5 h-3.5" />{overlay ? 'Preview' : 'Shared preview'}
        </span>
        <p className="text-sm text-slate-500 min-w-0">
          {overlay ? 'What applicants see. Nothing here is saved or sent.' : 'A read-only look at this assessment. Anything you type stays in this browser and is not sent.'}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {answeredCount > 0 && (
            <button type="button" onClick={() => setAnswers({})} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 dark:hover:bg-white/5">
              <RotateCcw className="w-3.5 h-3.5" />Clear answers
            </button>
          )}
          {overlay && (
            <>
              <button type="button" onClick={() => setShowKey((v) => !v)} aria-pressed={showKey}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm font-medium ${showKey ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-500/15' : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
                <KeyRound className="w-3.5 h-3.5" />Answer key
              </button>
              <button type="button" onClick={onClose} aria-label="Close preview" className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10">
                <X className="w-5 h-5" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className={overlay ? 'flex-1 overflow-y-auto' : ''}>
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-8">
          {/* Section outline */}
          <aside className="hidden lg:block">
            <div className="sticky top-6 space-y-1">
              <p className="px-2 text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">Sections</p>
              {sections.map((s) => (
                <button key={s.firstId} type="button" onClick={() => jump(s.firstId)}
                  className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-white dark:hover:bg-white/5">
                  <span className="block text-sm font-medium text-slate-700 truncate">{s.name}</span>
                  <span className="block text-xs text-slate-400">{s.count} question{s.count === 1 ? '' : 's'}{showKey ? ` · ${s.points} pts` : ''}</span>
                </button>
              ))}
              {showKey && (
                <div className="mt-4 rounded-lg border border-slate-200 bg-card px-3 py-2.5 text-xs text-slate-500 space-y-1">
                  <p><span className="font-semibold text-slate-700">{totalPoints}</span> points in total</p>
                  {a.passingScore != null && <p>Pass at <span className="font-semibold text-slate-700">{a.passingScore}</span></p>}
                  {autoMax > 0 && <p>Your picks: <span className="font-semibold text-slate-700">{autoScore}/{autoMax}</span> auto-graded</p>}
                </div>
              )}
            </div>
          </aside>

          <div className="min-w-0 space-y-6">
            {/* Overview — the card applicants read before they start. */}
            <div className="rounded-2xl border border-slate-200 bg-card p-6">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-brand-600" />
                <h2 className="font-semibold text-slate-900">{a.title || 'Untitled assessment'}</h2>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1"><ListChecks className="w-3.5 h-3.5" />{questions.length} question{questions.length === 1 ? '' : 's'}</span>
                {a.timeLimitMins ? <span className="inline-flex items-center gap-1"><Timer className="w-3.5 h-3.5" />{a.timeLimitMins} min</span> : null}
                {a.proctored && <span className="inline-flex items-center gap-1"><Eye className="w-3.5 h-3.5" />Proctored</span>}
              </div>
              {a.description && <p className="mt-3 text-sm text-slate-600 whitespace-pre-wrap">{a.description}</p>}
              {a.instructions && <p className="mt-2 text-sm text-slate-500 whitespace-pre-wrap rounded-lg bg-slate-50 dark:bg-white/5 p-3">{a.instructions}</p>}
              {(timed || a.proctored || hasVideo || hasAudio) && (
                <ul className="mt-4 space-y-2 text-sm text-slate-600">
                  {timed && <li className="flex gap-2"><Timer className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />You have {a.timeLimitMins} minutes once you start. The clock keeps running if you close the page, and it submits by itself at zero.</li>}
                  {a.proctored && <li className="flex gap-2"><Monitor className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />Proctored: your camera stays on and your entire screen is shared the whole time. Pictures of both are taken at random moments, and leaving the page is noted.</li>}
                  {hasVideo && <li className="flex gap-2"><Video className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />Some questions are answered on camera — you record a short video.</li>}
                  {hasAudio && <li className="flex gap-2"><Mic className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />Some questions are answered out loud — you record your voice.</li>}
                  {oneSitting && <li className="flex gap-2"><AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />One sitting: once you submit, you can&apos;t change your answers.</li>}
                </ul>
              )}
            </div>

            {/* The paper */}
            <div className="rounded-2xl border border-slate-200 bg-card">
              <div className="sticky top-0 z-10 rounded-t-2xl border-b border-slate-200 bg-card/95 backdrop-blur px-6 py-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="font-semibold text-slate-900 min-w-0 truncate">{a.title || 'Untitled assessment'}</h2>
                <span className="text-xs text-slate-500 tabular-nums">{answeredCount}/{questions.length} answered</span>
                {a.timeLimitMins ? (
                  <span className="ml-auto inline-flex items-center gap-1 text-sm px-2.5 py-1 rounded-lg tabular-nums font-medium bg-slate-100 text-slate-600" title="The clock does not run in a preview">
                    <Clock className="w-3.5 h-3.5" />{mmss(Number(a.timeLimitMins) * 60)}
                  </span>
                ) : null}
              </div>

              <div className="p-6">
                {questions.length === 0 ? (
                  <p className="py-10 text-center text-sm text-slate-400">No questions yet. Add some in the editor, or import JSON.</p>
                ) : (
                  <div className="space-y-7">
                    {questions.map((q, idx) => {
                      const ans = answers[q.id];
                      const section = sectionOf(q);
                      const sectionStarts = !!section && section !== (idx > 0 ? sectionOf(questions[idx - 1]) : '');
                      const options = q.type === 'true_false' ? TRUE_FALSE : q.options;
                      return (
                        <Fragment key={q.id}>
                          {sectionStarts && (
                            <div className={`border-b border-slate-200 pb-2 ${idx > 0 ? 'pt-4' : ''}`}>
                              <p className="text-xs font-semibold uppercase tracking-wide text-brand-600">Section</p>
                              <h3 className="text-base font-semibold text-slate-900">{section}</h3>
                            </div>
                          )}
                          <div id={`pq-${q.id}`} className="scroll-mt-20">
                            <div className="flex items-start gap-3">
                              <p className="flex-1 font-medium text-slate-800 whitespace-pre-wrap">
                                <span className="text-slate-400 mr-1">{idx + 1}.</span>{q.prompt || <span className="text-slate-400 italic">No prompt yet</span>}
                                {q.required && <span className="text-rose-500"> *</span>}
                              </p>
                              {showKey && (
                                <span className="shrink-0 text-xs font-medium rounded-full bg-slate-100 text-slate-600 px-2 py-0.5 tabular-nums">{q.points || 0} pt{q.points === 1 ? '' : 's'}</span>
                              )}
                            </div>
                            {q.type === 'multi_select' && <p className="text-xs text-slate-500 mt-0.5">Select all that apply.</p>}

                            <div className="mt-2">
                              {AUTO_GRADED.includes(q.type) && (
                                <div className={q.type === 'true_false' ? 'grid grid-cols-2 gap-2 max-w-sm' : 'space-y-2'}>
                                  {options.map((opt) => {
                                    const checked = (ans?.optionIds || []).includes(opt.id);
                                    const correct = showKey && q.correctOptionIds.includes(opt.id);
                                    const wrongPick = showKey && checked && !q.correctOptionIds.includes(opt.id);
                                    return (
                                      <label key={opt.id} className={`flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer text-sm ${
                                        correct ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-500/10'
                                          : wrongPick ? 'border-rose-300 bg-rose-50 dark:bg-rose-500/10'
                                            : checked ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/15' : 'border-slate-200 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
                                        <input type={q.type === 'multi_select' ? 'checkbox' : 'radio'} name={`preview-${q.id}`} checked={checked} onChange={() => toggleOption(q, opt.id)} className="accent-brand-600" />
                                        <span className="flex-1">{opt.label || <span className="text-slate-400 italic">Empty option</span>}</span>
                                        {correct && <CheckCircle2 className="w-4 h-4 text-emerald-600" aria-label="Correct answer" />}
                                      </label>
                                    );
                                  })}
                                </div>
                              )}
                              {q.type === 'short_text' && <input value={ans?.text || ''} onChange={(e) => setAnswer(q.id, { text: e.target.value })} className={input} />}
                              {q.type === 'long_text' && <textarea rows={5} value={ans?.text || ''} onChange={(e) => setAnswer(q.id, { text: e.target.value })} className={input} />}
                              {q.type === 'external_link' && <input type="url" placeholder="https://…" value={ans?.link || ''} onChange={(e) => setAnswer(q.id, { link: e.target.value })} className={input} />}
                              {q.type === 'file_upload' && (
                                <span className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-500 cursor-not-allowed" title="Uploads are off in a preview">
                                  <Upload className="w-4 h-4" />Upload file
                                </span>
                              )}
                              {q.type === 'code' && (
                                <div className="rounded-xl border border-slate-200 overflow-hidden">
                                  <div className="flex items-center justify-between px-4 py-2 bg-slate-900 text-slate-300 text-xs">
                                    <span className="inline-flex items-center gap-1.5"><Code2 className="w-3.5 h-3.5" />{String(q.config?.codeLanguage || 'code')}</span>
                                    <span className="text-slate-500">{a.proctored ? 'Paste disabled · ' : ''}reviewed by the team</span>
                                  </div>
                                  <CodeEditor
                                    value={ans?.text ?? String(q.config?.starterCode || '')}
                                    language={String(q.config?.codeLanguage || 'javascript')}
                                    onChange={(v) => setAnswer(q.id, { text: v })}
                                    allowPaste
                                    minHeight="200px"
                                  />
                                </div>
                              )}
                              {(q.type === 'video' || q.type === 'audio') && (
                                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 dark:bg-white/5 px-4 py-5 flex flex-wrap items-center gap-3">
                                  <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-brand-600 text-white">
                                    {q.type === 'audio' ? <Mic className="w-5 h-5" /> : <Video className="w-5 h-5" />}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="text-sm font-medium text-slate-700">Record your {q.type === 'audio' ? 'voice' : 'video'} answer</p>
                                    <p className="text-xs text-slate-500">Up to {mmss(Number(q.config?.maxRecordingSeconds) || 120)}. Recording is off in a preview.</p>
                                  </div>
                                </div>
                              )}
                            </div>

                            {showKey && q.rubric && (
                              <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 dark:bg-violet-500/10 px-3 py-2">
                                <p className="text-xs font-medium text-violet-800">{q.type === 'code' ? 'Model solution / rubric' : 'Grading rubric'}</p>
                                <p className="mt-0.5 text-xs text-violet-700 whitespace-pre-wrap">{q.rubric}</p>
                              </div>
                            )}
                            {showKey && AUTO_GRADED.includes(q.type) && q.correctOptionIds.length === 0 && (
                              <p className="mt-2 text-xs text-rose-600">No correct answer marked — this question can&apos;t be auto-graded.</p>
                            )}
                          </div>
                        </Fragment>
                      );
                    })}
                  </div>
                )}

                <div className="mt-8">
                  <button type="button" disabled className="w-full h-11 bg-brand-600 text-white rounded-lg font-medium opacity-60 cursor-not-allowed">
                    Submit assessment
                  </button>
                  <p className="mt-2 text-center text-xs text-slate-400">
                    {oneSitting ? 'Once you submit, your answers are final.' : 'Your answers save as you go. We review your latest version.'} (Submitting is off in a preview.)
                  </p>
                </div>
              </div>
            </div>

            {showKey && a.aiRubric && (
              <div className="rounded-2xl border border-violet-200 bg-violet-50/60 dark:bg-violet-500/10 p-5">
                <p className="text-sm font-medium text-violet-800">AI scoring guide</p>
                <p className="mt-1 text-sm text-violet-700 whitespace-pre-wrap">{a.aiRubric}</p>
                <p className="mt-2 text-xs text-violet-600">Never shown to applicants.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
  return overlay ? createPortal(tree, document.body) : tree;
}

export default AssessmentPreview;
