'use client';

import { useEffect, useState } from 'react';
import { BadgeCheck, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { applicationApi, type BulkLevelResult } from '@/lib/services/intake-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { SelectMenu } from '@/components/shared/SelectMenu';

type Use = 'recommended' | 'self' | 'level';
const CHUNK = 100;

/**
 * Approve the level of every selected applicant at once.
 *
 * Doing it one by one was the only way, after a review had suggested a level
 * for two hundred people. Which level is the admin's choice, because the review
 * and the applicant can disagree: on an imported intake the review often says
 * Beginner for someone who picked Intermediate, as it lacks the answers its
 * rules check. The counts come from the server (a dry run) before anything is
 * written.
 */
export function BulkApproveLevels({
  cohortId, selectedIds, levels, onClose, onDone,
}: {
  cohortId: string;
  selectedIds: string[];
  levels: { key: string; label: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [use, setUse] = useState<Use>('recommended');
  const [level, setLevel] = useState(levels[0]?.key ?? '');
  const [preview, setPreview] = useState<BulkLevelResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const labelOf = (key: string) => levels.find((l) => l.key === key)?.label ?? key;
  // The parent passes a fresh array each render; check again only when the
  // selection itself changes.
  const selectionKey = selectedIds.join(',');

  useEffect(() => {
    let live = true;
    if (use === 'level' && !level) return;
    setChecking(true);
    applicationApi.bulkConfirmLevels(cohortId, selectedIds, { use, level: use === 'level' ? level : undefined, dry: true })
      .then((res) => { if (live) setPreview(res?.data ?? null); })
      .catch((e) => { if (live) { setPreview(null); toast.error(extractApiErrorMessage(e, 'Could not check these levels')); } })
      .finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cohortId, selectionKey, use, level]);

  const approve = async () => {
    setProgress({ done: 0, total: selectedIds.length });
    let approved = 0;
    let skipped = 0;
    let failed = 0;
    try {
      for (let i = 0; i < selectedIds.length; i += CHUNK) {
        const batch = selectedIds.slice(i, i + CHUNK);
        const res = await applicationApi.bulkConfirmLevels(cohortId, batch, { use, level: use === 'level' ? level : undefined });
        approved += res?.data?.approved ?? 0;
        skipped += res?.data?.skipped?.length ?? 0;
        failed += res?.data?.failed?.length ?? 0;
        setProgress({ done: Math.min(i + CHUNK, selectedIds.length), total: selectedIds.length });
      }
      toast.success(`Approved ${approved} level${approved === 1 ? '' : 's'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}`);
      onDone();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, `Stopped after ${approved} approved`));
      onDone();
    } finally {
      setProgress(null);
    }
  };

  const choices: { value: Use; label: string; hint: string }[] = [
    { value: 'recommended', label: 'The suggested level', hint: 'What the AI level review recommended.' },
    { value: 'self', label: 'Their own answer', hint: 'The level each applicant picked on the form.' },
    { value: 'level', label: 'One level for everyone', hint: 'Choose it below.' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={progress ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="bulk-level-title" className="w-full max-w-lg rounded-2xl bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2 text-brand-700">
            <BadgeCheck className="h-5 w-5" />
            <h3 id="bulk-level-title" className="font-semibold text-slate-900">Approve levels for {selectedIds.length} applicant{selectedIds.length === 1 ? '' : 's'}</h3>
          </div>
          <button onClick={onClose} disabled={!!progress} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-medium text-slate-600">Approve which level?</legend>
            {choices.map((c) => (
              <label key={c.value} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${use === c.value ? 'border-brand-400 bg-brand-50' : 'border-slate-200 hover:border-slate-300'}`}>
                <input type="radio" name="bulk-level-use" checked={use === c.value} onChange={() => setUse(c.value)} className="mt-1" />
                <span>
                  <span className="block text-sm font-medium text-slate-900">{c.label}</span>
                  <span className="block text-xs text-slate-500">{c.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {use === 'level' && (
            <SelectMenu value={level} onChange={setLevel} options={levels.map((l) => ({ value: l.key, label: l.label }))} ariaLabel="Level for everyone" />
          )}

          <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm" aria-live="polite">
            {checking || !preview ? (
              <span className="inline-flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Checking…</span>
            ) : (
              <>
                <p className="text-slate-800">
                  <strong>{preview.toApprove}</strong> will be approved
                  {Object.keys(preview.byLevel).length > 0 && (
                    <>: {Object.entries(preview.byLevel).map(([k, n]) => `${n} ${labelOf(k)}`).join(', ')}</>
                  )}
                  .
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {preview.changing} get a different level from the one they hold now
                  {preview.alreadyConfirmed ? `; ${preview.alreadyConfirmed} are already approved at it` : ''}.
                </p>
                {preview.skipped.length > 0 && (
                  <p className="mt-1 text-xs text-amber-700">
                    {preview.skipped.length} skipped: {Array.from(new Set(preview.skipped.map((s) => s.reason))).join('; ')}
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-4">
          <button onClick={onClose} disabled={!!progress} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700">Cancel</button>
          <button
            onClick={approve}
            disabled={!!progress || checking || !preview?.toApprove}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {progress ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />}
            {progress ? `Approving ${progress.done}/${progress.total}…` : `Approve ${preview?.toApprove ?? ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
