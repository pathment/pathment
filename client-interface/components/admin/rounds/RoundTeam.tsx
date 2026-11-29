'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Trash2, UserPlus } from 'lucide-react';
import { qk, useApiQuery, useInvalidate } from '@/lib/query';
import { clanApi } from '@/lib/services/clan-api';
import { mentorApi } from '@/lib/services/mentor-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Person, SelectMenu, personOptions, type PersonLike } from '@/components/shared';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { EmptyState, field, label as labelCls, primaryBtn } from '@/components/admin/pools/poolUi';
import type { RoundDetail } from '@/lib/services/round-api';

/**
 * Who reviews this round.
 *
 * A round is a clan, so its mentors are the clan's — but the round's own
 * screen only ever linked away to the clan screens to say so, which read as
 * "a round cannot have mentors at all". It manages them here, through the
 * same clan endpoints, so there is still one roster and not two.
 */

const ROLE_LABEL: Record<string, string> = {
  lead_mentor: 'Lead mentor',
  co_mentor: 'Co-mentor',
  core_team: 'Core team',
};

export function RoundTeam({ data, onChange, canManage }: {
  data: RoundDetail; onChange: () => void; canManage: boolean;
}) {
  const { round } = data;
  const invalidate = useInvalidate();
  const confirm = useConfirm();
  const [picked, setPicked] = useState('');
  const [role, setRole] = useState<'co_mentor' | 'lead_mentor' | 'core_team'>('co_mentor');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const { data: mentors } = useApiQuery({
    queryKey: qk.admin.mentorList(1, 50, search),
    queryFn: () => mentorApi.getAll({ search: search || undefined, limit: 50 })
      .then((r: { data?: { mentors?: PersonLike[] } }) => r?.data?.mentors ?? []),
  });

  const already = new Set(round.mentors.map((m) => m.id));
  const options = personOptions((mentors || []).filter((m) => !already.has(String(m.id))), {
    empty: 'Choose a mentor',
  });

  const refresh = () => { invalidate(qk.round.detail(round.id)); onChange(); };

  const add = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      await clanApi.addMember(round.id, picked, role);
      toast.success('Added to the round');
      setPicked('');
      refresh();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not add them'));
    } finally { setBusy(false); }
  };

  const remove = async (id: string, name: string, theirRole: string) => {
    const yes = await confirm({
      title: `Remove ${name}?`,
      description: 'They stop reviewing this round. Work they have already reviewed is unchanged.',
      confirmLabel: 'Remove',
      variant: 'danger',
    });
    if (!yes) return;
    try {
      await clanApi.removeMember(round.id, id, theirRole as 'lead_mentor');
      toast.success('Removed');
      refresh();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not remove them'));
    }
  };

  return (
    <div className="space-y-4">
      <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-slate-600">
        Mentors here review what candidates hand in, answer requests for more time, and see the round
        among their own clans. Candidates are not listed here.
      </p>

      {round.mentors.length === 0 ? (
        <EmptyState
          title="Nobody is reviewing this round"
          text="Work candidates hand in will sit unreviewed, and a shortlist cannot be confirmed with reviews outstanding."
        />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {round.mentors.map((m) => (
            <li key={m.id} className="flex items-center gap-3 px-4 py-3">
              <Person person={m} size="sm" className="flex-1" />
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-slate-600">
                {ROLE_LABEL[m.role] || m.role}
              </span>
              {canManage && (
                <button
                  onClick={() => remove(m.id, m.name, m.role)}
                  aria-label={`Remove ${m.name}`}
                  className="shrink-0 rounded-lg p-2 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && (
        <div className="space-y-3 rounded-xl border border-border p-4">
          <p className="text-sm font-medium text-slate-800">Add a mentor</p>
          <div>
            <span className={labelCls}>Who</span>
            <SelectMenu
              value={picked}
              onChange={setPicked}
              options={options}
              onSearch={setSearch}
              searchable
              placeholder="Choose a mentor"
              ariaLabel="Mentor"
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="round-team-role">As</label>
            <select id="round-team-role" value={role} onChange={(e) => setRole(e.target.value as 'co_mentor')} className={field}>
              <option value="co_mentor">Co-mentor</option>
              <option value="lead_mentor">Lead mentor</option>
              <option value="core_team">Core team</option>
            </select>
          </div>
          <button onClick={add} disabled={busy || !picked} className={primaryBtn}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Add to the round
          </button>
        </div>
      )}
    </div>
  );
}
