'use client';

import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { PinnedClanScope, type ClanLite } from '@/lib/context/ClanContext';
import { pinPortalScope } from '@/lib/services/portal-scope';
import { roundApi, type RoundDetail } from '@/lib/services/round-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { SelectMenu } from '@/components/shared';
import { ClanReview } from '@/components/mentor/ClanReview';
import type { CohortMentee } from '@/lib/hooks/mentor';

/**
 * A round's Candidates tab: clan review, on this round.
 *
 * A round is a clan of another kind, so its candidates are stepped through
 * with the mentor's own screen — the same roster rail, the same task list,
 * Assign a task, reviewing what was handed in. Not a lookalike: `ClanReview`
 * is the component `/mentor/review` renders.
 *
 * Two things make it work from an admin page:
 *   - `PinnedClanScope` tells the screen and its hooks which clan this is,
 *     without touching the viewer's own mentor clan picker;
 *   - `pinPortalScope` makes the requests ask as a mentor of this clan, the
 *     question that screen's endpoints answer.
 *
 * The admin does NOT join the round to see it. The server counts anybody who
 * may `pool.review` the round as its mentor for exactly these requests
 * (`authzService.roundUnderReview`).
 *
 * Beside each person's name is their LEVEL, as a picker: changing it hands
 * them that level's work (courses included) from that moment.
 */
export function RoundClanReview({ data, onChange }: { data: RoundDetail; onChange: () => void }) {
  const { round, candidates } = data;
  const pathname = usePathname();
  const clan = useMemo<ClanLite>(
    () => ({ id: round.id, name: round.name, avatarUrl: round.avatarUrl, frozenAt: round.frozenAt, programId: round.programId }),
    [round.id, round.name, round.avatarUrl, round.frozenAt, round.programId],
  );

  /** The levels you may put somebody at: the intake's, then any a rule names. */
  const levelOptions = useMemo(() => {
    const fromIntake = (round.cohort?.levels || []).map((l) => ({ value: l.key, label: l.label || l.key }));
    const known = new Set(fromIntake.map((l) => l.value));
    const fromRules = [...new Set(round.levelRules.map((r) => r.level))]
      .filter((k) => !known.has(k))
      .map((k) => ({ value: k, label: k }));
    return [...fromIntake, ...fromRules];
  }, [round.cohort, round.levelRules]);

  const levelOf = useMemo(
    () => new Map(candidates.filter((c) => c.userId).map((c) => [c.userId as string, c.level])),
    [candidates],
  );

  const badge = useCallback((mentee: CohortMentee, refresh: () => void) => (
    <LevelPicker
      roundId={round.id}
      userId={mentee.id}
      level={levelOf.get(mentee.id) ?? null}
      options={levelOptions}
      onChanged={() => { onChange(); refresh(); }}
    />
  ), [round.id, levelOf, levelOptions, onChange]);

  return <PinnedReview clan={clan} basePath={pathname} badge={badge} />;
}

/** Their level, shown, and changed from the same place. */
function LevelPicker({ roundId, userId, level, options, onChanged }: {
  roundId: string;
  userId: string;
  level: string | null;
  options: { value: string; label: string }[];
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const all = [
    ...options,
    ...(level && !options.some((o) => o.value === level) ? [{ value: level, label: level }] : []),
    { value: '', label: 'No level' },
  ];

  const change = async (next: string) => {
    if ((next || null) === level) return;
    setBusy(true);
    try {
      const out = await roundApi.setMemberLevel(roundId, userId, next || null);
      toast.success(out.assigned
        ? `Level changed. ${out.assigned} piece${out.assigned === 1 ? '' : 's'} of work handed out.`
        : next ? 'Level changed. That level has no new work for them.' : 'Level removed.');
      onChanged();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not change the level'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-1.5">
      <SelectMenu
        value={level || ''}
        onChange={(v) => void change(v)}
        options={all}
        ariaLabel="Level"
        placeholder="No level"
        disabled={busy}
        className="min-w-36"
      />
      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-600" />}
    </span>
  );
}

/** An admin opens a candidate on the admin person page, never the mentor portal's. */
const adminProfileHref = (personId: string) => `/admin/mentees/${personId}`;

function PinnedReview({ clan, basePath, badge }: {
  clan: ClanLite;
  basePath: string;
  badge: (mentee: CohortMentee, refresh: () => void) => React.ReactNode;
}) {
  const [ready, setReady] = useState(false);
  // Pinned before the screen mounts, so its very first request already asks
  // about this round; put back the moment the tab is left.
  useLayoutEffect(() => {
    const unpin = pinPortalScope('mentor', clan.id);
    // The render has to wait for the pin, which is set outside React.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
    return () => { unpin(); setReady(false); };
  }, [clan.id]);

  const keep = useMemo(() => ['tab'], []);
  if (!ready) return null;
  return (
    <PinnedClanScope clan={clan}>
      <ClanReview
        pinnedClanId={clan.id}
        basePath={basePath}
        keepParams={keep}
        profileHref={adminProfileHref}
        menteeBadge={badge}
      />
    </PinnedClanScope>
  );
}
