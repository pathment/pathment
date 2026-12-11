'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

/**
 * Delete something, having first said exactly what goes.
 *
 * Two gates, and they do different jobs. The PREVIEW is so nobody confirms a
 * number they have not seen — "12 applications, 8 attempts, 31 snapshots" is
 * the difference between deleting test data and deleting an intake somebody
 * was mid-way through. The BLOCKERS are the cases that are not test data at
 * all; they are shown in full, and getting past them takes a second, explicit
 * choice rather than the same button pressed harder.
 *
 * Typing the name is the last gate, because this cannot be undone.
 */

export interface DeletionPreview {
  kind: string;
  id: string;
  name: string;
  counts: Record<string, number>;
  detaches?: Record<string, { id: string; name: string }> | null;
  blockers: { key: string; count: number; text: string }[];
}

const COUNT_LABEL: Record<string, string> = {
  applications: 'applications',
  accepted: 'of them accepted',
  assessmentSubmissions: 'assessment attempts (with their proctoring)',
  assessmentsAttached: 'assessments attached to it',
  candidates: 'candidates',
  placed: 'of them placed into a clan',
  work: 'pieces of work handed out',
  memberships: 'memberships',
  intakesDetached: 'intakes that feed it (detached, not deleted)',
  // A clan: its memberships and its own history. Work handed out in it is kept.
  mentees: 'mentee memberships (they keep their account, enrollment and work)',
  mentors: 'mentor memberships',
  approvals: 'certificate approvals',
  reviewSessions: 'review sessions',
  nominations: 'nominations',
  badges: 'badges earned in it',
};

export function DeleteWithPreview({ what, load, remove, onDeleted, label = 'Delete' }: {
  /** The word for this thing, as the person reading would say it. */
  what: string;
  load: () => Promise<DeletionPreview>;
  remove: (force: boolean) => Promise<unknown>;
  onDeleted: () => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [typed, setTyped] = useState('');
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setPreview(null); setTyped(''); setForce(false); setError('');
    load()
      .then(setPreview)
      .catch((e) => setError(extractApiErrorMessage(e, 'Could not work out what would be deleted')));
  }, [open, load]);

  const blocked = Boolean(preview?.blockers.length);
  const ready = Boolean(preview) && typed.trim() === preview?.name && (!blocked || force);

  const go = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await remove(force);
      toast.success(`${preview?.name} deleted`);
      setOpen(false);
      onDeleted();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not delete it'));
    } finally { setBusy(false); }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50"
      >
        <Trash2 className="h-4 w-4" /> {label}
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:bg-rose-500/10">
      <p className="text-sm font-medium text-rose-900 dark:text-rose-200">Delete this {what}?</p>

      {!preview && !error && (
        <p className="mt-2 flex items-center gap-2 text-xs text-rose-800">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working out what would go…
        </p>
      )}
      {error && <p className="mt-2 text-xs text-rose-800">{error}</p>}

      {preview && (
        <>
          <p className="mt-2 text-xs text-rose-800 dark:text-rose-200">This cannot be undone. It would delete:</p>
          <ul className="mt-1.5 space-y-0.5 text-xs text-rose-900 dark:text-rose-100">
            {Object.entries(preview.counts).map(([key, n]) => (
              <li key={key}><span className="font-semibold tabular-nums">{n}</span> {COUNT_LABEL[key] || key}</li>
            ))}
          </ul>

          {preview.detaches && Object.entries(preview.detaches).map(([key, row]) => (
            <p key={key} className="mt-1.5 text-xs text-rose-800">
              {key === 'pool' ? 'The old pool it was migrated from' : 'The round it feeds'}
              {' '}(<span className="font-medium">{row.name}</span>){' '}
              {key === 'pool' ? 'goes with it.' : 'stays, and simply feeds nothing.'}
            </p>
          ))}

          {blocked && (
            <div className="mt-3 rounded-lg border border-rose-300 bg-white/70 p-3 dark:bg-slate-900/40">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-900 dark:text-rose-200">
                <AlertTriangle className="h-3.5 w-3.5" /> This is not test data
              </p>
              <ul className="mt-1 space-y-1 text-xs text-rose-800 dark:text-rose-200">
                {preview.blockers.map((b) => <li key={b.key}>{b.text}</li>)}
              </ul>
              <label className="mt-2 flex items-start gap-2 text-xs text-rose-900 dark:text-rose-200">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="mt-0.5 accent-rose-600" />
                Delete it anyway. I understand what is listed above.
              </label>
            </div>
          )}

          <label className="mt-3 block text-xs font-medium text-rose-900 dark:text-rose-200" htmlFor="delete-confirm">
            Type <span className="font-mono">{preview.name}</span> to confirm
          </label>
          <input
            id="delete-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={preview.name}
            className="mt-1 w-full rounded-lg border border-rose-300 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />

          <div className="mt-3 flex justify-end gap-2">
            <button onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-white/60">Cancel</button>
            <button
              onClick={go}
              disabled={!ready || busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Delete {what}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
