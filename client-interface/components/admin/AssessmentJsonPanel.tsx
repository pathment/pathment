'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Copy, Download, FileJson, Upload, X } from 'lucide-react';

import {
  ASSESSMENT_JSON_TEMPLATE, assessmentJsonFileName, assessmentToJsonString, parseAssessmentJson,
  type AssessmentJson,
} from '@/lib/utils/assessment-json';

/**
 * "Import / export JSON" for the assessment editor. Export copies or downloads
 * what is in the editor now; import parses pasted (or uploaded) JSON and hands it
 * to `onLoad`, which fills the editor. Nothing is saved until the admin presses
 * Save, and an import never changes the assessment's status.
 */
export function AssessmentJsonPanel({ current, onLoad, onClose }: {
  current: () => AssessmentJson;
  /** Resolve false to keep the panel open (e.g. the admin cancelled a replace). */
  onLoad: (data: AssessmentJson) => Promise<boolean> | boolean;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const res = parseAssessmentJson(text);
    if (!res.ok) { setError(res.error); return; }
    setError(null);
    if (!(await onLoad(res.data))) return;
    const n = res.data.questions.length;
    const points = res.data.questions.reduce((s, q) => s + q.points, 0);
    toast.success(`Loaded ${n} question${n === 1 ? '' : 's'} (${points} pts) — review, then Save`);
    setText('');
    onClose();
  };
  const copy = async () => {
    const json = assessmentToJsonString(current());
    try { await navigator.clipboard.writeText(json); toast.success('Assessment JSON copied'); }
    catch { setText(json); toast.message('Put it in the box below — select it and copy'); }
  };
  const download = () => {
    const data = current();
    const blob = new Blob([assessmentToJsonString(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = assessmentJsonFileName(data.assessment.title);
    link.click();
    URL.revokeObjectURL(url);
  };
  const upload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { setText(String(reader.result || '')); setError(null); };
    reader.readAsText(file);
    e.target.value = '';
  };

  const btn = 'text-xs font-medium text-slate-600 border border-slate-200 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-white/5 inline-flex items-center gap-1.5';

  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50/30 dark:bg-brand-500/5 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-700 inline-flex items-center gap-1.5"><FileJson className="w-4 h-4 text-brand-600" />Import / export JSON</p>
        <button type="button" onClick={onClose} aria-label="Close JSON panel" className="p-1 rounded-md text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"><X className="w-4 h-4" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-500">Export:</span>
        <button type="button" onClick={() => void copy()} className={btn}><Copy className="w-3.5 h-3.5" />Copy</button>
        <button type="button" onClick={download} className={btn}><Download className="w-3.5 h-3.5" />Download .json</button>
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-xs text-slate-500">Import:</span>
        <label className={`${btn} cursor-pointer`}>
          <Upload className="w-3.5 h-3.5" />Upload .json
          <input type="file" accept="application/json,.json" onChange={upload} className="hidden" />
        </label>
        <button type="button" onClick={() => { setText(ASSESSMENT_JSON_TEMPLATE); setError(null); }} className={btn}>Insert example</button>
      </div>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setError(null); }} rows={8}
        placeholder={'Paste assessment JSON here: { "assessment": { … }, "questions": [ … ] }'}
        spellCheck={false}
        className="w-full border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs font-mono resize-y bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
      {error && <p className="text-xs text-rose-600" role="alert">{error}</p>}
      <button type="button" onClick={() => void load()} disabled={!text.trim()}
        className="w-full rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-sm font-medium py-2 disabled:opacity-50">
        Load into editor
      </button>
      <p className="text-[11px] text-slate-400">Loading replaces the title, settings and questions in this editor. The status stays as it is. Nothing is saved until you press Save.</p>
    </div>
  );
}

export default AssessmentJsonPanel;
