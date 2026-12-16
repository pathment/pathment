'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { useMentorCohort } from '@/lib/hooks/mentor';
import { useTalkPlaylists } from '@/lib/hooks/useTalkPlaylists';
import { useClan, isHistoricalMentorScope } from '@/lib/context/ClanContext';
import { qk, useApiQuery, useInvalidate } from '@/lib/query';
import { Person } from '@/components/shared/Person';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { MenteeTargetSelector, type MenteeScope } from '@/components/mentor/MenteeTargetSelector';
import { scheduleApi, type MealName, type MealTalkStatus } from '@/lib/services/schedule-api';
import { playlistSummary } from '@/lib/services/talk-playlists-api';
import { workspacePath } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

const MEALS: { key: MealName; label: string; time: string }[] = [
  { key: 'breakfast', label: 'Breakfast', time: '08:00' },
  { key: 'lunch', label: 'Lunch', time: '13:00' },
  { key: 'dinner', label: 'Dinner', time: '20:00' },
];
const KEEP = 'keep';
const STOP = 'stop';
const UNCHANGED: Record<MealName, string> = { breakfast: KEEP, lunch: KEEP, dinner: KEEP };
const NONE: Record<string, MealTalkStatus[]> = {};

/** One talk with each meal: pick a playlist per meal, and each day brings the next talk. */
export function MealTalksTab() {
  const { cohort } = useMentorCohort();
  const { playlists, loading: loadingPlaylists, error: playlistsError } = useTalkPlaylists();
  const { clans, activeClanId } = useClan();
  const historical = isHistoricalMentorScope(clans, activeClanId);
  const invalidate = useInvalidate();

  const [scope, setScope] = useState<MenteeScope>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menteeId, setMenteeId] = useState('');
  const [choice, setChoice] = useState<Record<MealName, string>>(UNCHANGED);
  const [times, setTimes] = useState<Record<MealName, string>>({ breakfast: '08:00', lunch: '13:00', dinner: '20:00' });
  const [saving, setSaving] = useState(false);

  // A different clan is a different set of people: never carry ids across.
  useEffect(() => { setSelected(new Set()); setMenteeId(''); }, [activeClanId]);

  const ids = useMemo(() => cohort.map((m) => m.id).sort(), [cohort]);
  const { data: status = NONE, loading, error } = useApiQuery<Record<string, MealTalkStatus[]>>({
    queryKey: qk.mentor.mealTalks(activeClanId || '', ids.join(',')),
    queryFn: async () => (await scheduleApi.getMealTalks(ids)).data.mentees,
    enabled: ids.length > 0,
    errorMessage: 'Could not load the talks already set up',
  });

  const targets = scope === 'all' ? ids : scope === 'selected' ? ids.filter((id) => selected.has(id)) : menteeId ? [menteeId] : [];
  const changes = MEALS.filter((m) => choice[m.key] !== KEEP);
  const options = [
    { value: KEEP, label: 'No change' },
    { value: STOP, label: 'No talk with this meal' },
    ...playlists.map((p) => ({
      value: p.id,
      label: p.title,
      group: 'Playlists',
      disabled: !p.talkCount,
      description: [p.category?.name, playlistSummary(p)].filter(Boolean).join(' · '),
    })),
  ];

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await scheduleApi.setMealTalks(targets, changes.map((m) => ({
        meal: m.key, time: times[m.key], playlistId: choice[m.key] === STOP ? null : choice[m.key],
      })));
      await invalidate(qk.mentor.mealTalksAll);
      const failed = data.results.filter((r) => !r.ok);
      if (data.saved) toast.success(`Saved for ${data.saved} ${data.saved === 1 ? 'mentee' : 'mentees'}`);
      if (failed.length) {
        const names = failed.map((f) => cohort.find((m) => m.id === f.menteeId)?.name || 'A mentee');
        toast.error(`Not saved for ${names.join(', ')}`, { description: failed[0].error, duration: 8000 });
      } else {
        setChoice(UNCHANGED);
      }
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save the talks'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <MenteeTargetSelector
        scope={scope}
        setScope={setScope}
        cohort={cohort}
        selectedMenteeIds={selected}
        setSelectedMenteeIds={setSelected}
        menteeId={menteeId}
        setMenteeId={setMenteeId}
      />

      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="text-sm font-semibold text-foreground">One talk with each meal</h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          Each day brings the next talk in the playlist. A missed talk waits, so nobody skips one. If a day already has an empty block for the meal, the talk goes there at that block&apos;s time.
        </p>
        {playlistsError && <p role="alert" className="mt-3 text-sm text-rose-600">{playlistsError}</p>}
        {!loadingPlaylists && !playlistsError && playlists.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            There are no playlists yet. <Link href={workspacePath('/mentor/talks?view=playlists')} className="font-medium text-brand-600 hover:underline dark:text-brand-400">Add one in Talks</Link>
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {MEALS.map((m) => (
              <div key={m.key} className="grid items-center gap-2 sm:grid-cols-[6rem_8rem_1fr]">
                <span className="text-sm font-medium text-foreground">{m.label}</span>
                <input
                  type="time"
                  aria-label={`${m.label} time`}
                  value={times[m.key]}
                  onChange={(e) => setTimes((prev) => ({ ...prev, [m.key]: e.target.value || m.time }))}
                  className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                <SelectMenu
                  ariaLabel={`${m.label} playlist`}
                  className="w-full"
                  value={choice[m.key]}
                  onChange={(value) => setChoice((prev) => ({ ...prev, [m.key]: value }))}
                  options={options}
                  disabled={loadingPlaylists}
                />
              </div>
            ))}
          </div>
        )}
        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={save}
            disabled={saving || historical || !changes.length || !targets.length}
            title={historical ? 'Completed programs are read-only' : undefined}
            className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save for {targets.length} {targets.length === 1 ? 'mentee' : 'mentees'}
          </button>
        </div>
      </section>

      <section className="rounded-2xl border border-border bg-card">
        <h2 className="border-b border-border px-5 py-4 text-sm font-semibold text-foreground">What each mentee has now</h2>
        {error ? <p className="p-5 text-sm text-rose-600">{error}</p> : loading ? (
          <div className="flex justify-center py-10" role="status"><Loader2 className="h-5 w-5 animate-spin text-brand-600" aria-label="Loading" /></div>
        ) : cohort.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No mentees in this clan yet.</p> : (
          <ul className="divide-y divide-border">
            {cohort.map((m) => (
              <li key={m.id} className="flex flex-col gap-3 px-5 py-3 lg:flex-row lg:items-center">
                <Person person={m} className="lg:w-64 lg:shrink-0" />
                {status[m.id]?.length ? (
                  <ul className="grid flex-1 gap-2 sm:grid-cols-3">
                    {status[m.id].map((s) => (
                      <li key={s.meal} className="min-w-0 text-sm">
                        <p className="text-xs text-muted-foreground"><span className="capitalize">{s.meal}</span> · {s.time}</p>
                        <p className="truncate font-medium text-foreground" title={s.playlistTitle}>{s.playlistTitle}</p>
                        <p className="text-xs text-muted-foreground">{s.total > 0 && s.watched >= s.total ? 'Finished' : `${s.watched} of ${s.total} watched`}</p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">No talks with meals</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
