'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { CalendarPlus, Loader2 } from 'lucide-react';
import { roundApi } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { field, label as labelCls, primaryBtn, secondaryBtn } from '@/components/admin/pools/poolUi';

/**
 * Give the whole round more time.
 *
 * Each candidate's deadline is their own — work is due N days after THEY
 * joined — which is the fair shape, and makes "everybody gets another week" a
 * trip through every candidate one at a time. This adds the same number of
 * days to each open deadline, so the windows people were given keep their
 * relative shape instead of collapsing onto one shared date.
 */
export function ExtendEveryone({ roundId, levels, onDone }: {
  roundId: string;
  levels: { key: string; label: string }[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState('7');
  const [level, setLevel] = useState('all');
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1) { toast.error('Give a whole number of days'); return; }
    setBusy(true);
    try {
      const out = await roundApi.extendEveryone(roundId, { days: n, level: level === 'all' ? null : level });
      toast.success(out.moved
        ? `${out.moved} deadline${out.moved === 1 ? '' : 's'} moved by ${n} day${n === 1 ? '' : 's'}`
        : 'Nothing to move — no open work with a deadline');
      setOpen(false);
      onDone();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not move the deadlines'));
    } finally { setBusy(false); }
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className={`${secondaryBtn} shrink-0`}>
        <CalendarPlus className="h-4 w-4" /> More time for everyone
      </button>
    );
  }

  return (
    <div className="w-full rounded-xl border border-border p-4">
      <p className="text-sm font-medium text-slate-800">More time for everyone</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Adds the same number of days to every open deadline. Work already handed in and approved is left alone.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="w-28">
          <label className={labelCls} htmlFor="extend-days">Days</label>
          <input
            id="extend-days"
            type="number"
            min={1}
            max={180}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className={field}
          />
        </div>
        {levels.length > 0 && (
          <div className="min-w-40 flex-1">
            <label className={labelCls} htmlFor="extend-level">Who</label>
            <select id="extend-level" value={level} onChange={(e) => setLevel(e.target.value)} className={field}>
              <option value="all">Everyone in the round</option>
              {levels.map((l) => <option key={l.key} value={l.key}>Only {l.label}</option>)}
            </select>
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={() => setOpen(false)} className={secondaryBtn}>Cancel</button>
          <button onClick={apply} disabled={busy} className={primaryBtn}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4" />} Move them
          </button>
        </div>
      </div>
    </div>
  );
}
