'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Copy, ExternalLink, Link2, Loader2, RefreshCw, X } from 'lucide-react';

import { assessmentApi } from '@/lib/services/assessment-api';
import { activeWorkspaceSlug } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { useConfirm } from '@/lib/context/ConfirmContext';

export interface PreviewShareState { enabled: boolean; token: string | null }

/** The link a person outside Pathment opens. It names the workspace, so the lookup stays inside it. */
export function previewShareUrl(token: string, workspace?: string | null): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const slug = workspace || activeWorkspaceSlug();
  return `${origin}${slug ? `/w/${slug}` : ''}/assessment-preview/${encodeURIComponent(token)}`;
}

/**
 * "Share a preview" for the assessment editor: a switch that lets anyone with
 * the link go through the saved assessment on the applicant's own screens — no login, no
 * answers, points or rubrics. Off stops the link at once; on again brings the
 * same link back; "New link" kills every copy of the old one.
 */
export function AssessmentSharePanel({ assessmentId, share, onChange, onClose }: {
  assessmentId: string | null | undefined;
  share: PreviewShareState;
  onChange: (next: PreviewShareState) => void;
  onClose: () => void;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<'toggle' | 'regenerate' | null>(null);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const url = share.token ? previewShareUrl(share.token, workspace) : '';

  const apply = async (kind: 'toggle' | 'regenerate', body: { enabled?: boolean; regenerate?: boolean }) => {
    if (!assessmentId) return;
    setBusy(kind);
    try {
      const next = await assessmentApi.setPreviewShare(assessmentId, body);
      setWorkspace(next.workspace || null);
      onChange({ enabled: next.enabled, token: next.token });
      if (kind === 'regenerate') toast.success('New link made. The old one no longer works.');
      else toast.success(next.enabled ? 'Preview link is on' : 'Preview link is off. It no longer opens.');
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not change sharing'));
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async () => {
    if (!(await confirm({
      title: 'Make a new link?',
      description: 'The current link stops working for everyone you sent it to.',
      confirmLabel: 'Make new link',
    }))) return;
    await apply('regenerate', { regenerate: true });
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(url); toast.success('Link copied'); }
    catch { toast.message('Select the link and copy it'); }
  };

  const btn = 'text-xs font-medium text-slate-600 border border-slate-200 rounded-lg px-2.5 py-1.5 hover:bg-slate-50 dark:hover:bg-white/5 inline-flex items-center gap-1.5 disabled:opacity-50';

  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50/30 dark:bg-brand-500/5 p-3.5 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-slate-700 inline-flex items-center gap-1.5"><Link2 className="w-4 h-4 text-brand-600" />Share a preview</p>
        <button type="button" onClick={onClose} aria-label="Close share panel" className="p-1 rounded-md text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"><X className="w-4 h-4" /></button>
      </div>

      {!assessmentId ? (
        <p className="text-xs text-slate-500">Create the assessment first, then you can share a preview link.</p>
      ) : (
        <>
          <label className="flex items-start gap-3 cursor-pointer">
            <button
              type="button" role="switch" aria-checked={share.enabled} disabled={busy !== null}
              onClick={() => void apply('toggle', { enabled: !share.enabled })}
              className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${share.enabled ? 'bg-brand-600' : 'bg-slate-300 dark:bg-slate-600'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${share.enabled ? 'translate-x-4' : 'translate-x-0.5'}`} />
            </button>
            <span className="text-sm text-slate-700">
              Anyone with the link can view it
              <span className="block text-xs text-slate-400">No Pathment account needed. They go through the saved version on the same screens an applicant gets, without the answers, points or rubrics. Nothing they enter is saved.</span>
            </span>
            {busy === 'toggle' && <Loader2 className="w-4 h-4 animate-spin text-brand-600 shrink-0" />}
          </label>

          {share.enabled && share.token && (
            <div className="space-y-2">
              <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Preview link"
                className="w-full border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 text-xs font-mono bg-card text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500" />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void copy()} className={btn}><Copy className="w-3.5 h-3.5" />Copy link</button>
                <a href={url} target="_blank" rel="noopener noreferrer" className={btn}><ExternalLink className="w-3.5 h-3.5" />Open</a>
                <button type="button" onClick={() => void regenerate()} disabled={busy !== null} className={`${btn} ml-auto`}>
                  {busy === 'regenerate' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}New link
                </button>
              </div>
              <p className="text-[11px] text-slate-400">Unsaved edits don&apos;t show until you press Save. Turning this off stops the link at once; turning it on again brings the same link back.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default AssessmentSharePanel;
