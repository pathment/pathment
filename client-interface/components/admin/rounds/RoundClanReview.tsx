'use client';

import { useLayoutEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { PinnedClanScope, type ClanLite } from '@/lib/context/ClanContext';
import { pinPortalScope } from '@/lib/services/portal-scope';
import type { RoundDetail } from '@/lib/services/round-api';
import { ClanReview } from '@/components/mentor/ClanReview';

/**
 * A round's Candidates tab: clan review, on this round.
 *
 * A round is a clan of another kind, so its candidates are stepped through
 * with the mentor's own screen — the same roster rail, the same task list,
 * Assign a task, reviewing what was handed in, attendance and notes. Not a
 * lookalike: `ClanReview` is the component `/mentor/review` renders.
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
 */
export function RoundClanReview({ data }: { data: RoundDetail }) {
  const { round } = data;
  const pathname = usePathname();
  const clan = useMemo<ClanLite>(
    () => ({ id: round.id, name: round.name, avatarUrl: round.avatarUrl, frozenAt: round.frozenAt, programId: round.programId }),
    [round.id, round.name, round.avatarUrl, round.frozenAt, round.programId],
  );
  return <PinnedReview clan={clan} basePath={pathname} />;
}

/** An admin opens a candidate on the admin person page, never the mentor portal's. */
const adminProfileHref = (personId: string) => `/admin/mentees/${personId}`;

function PinnedReview({ clan, basePath }: { clan: ClanLite; basePath: string }) {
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
      <ClanReview pinnedClanId={clan.id} basePath={basePath} keepParams={keep} profileHref={adminProfileHref} />
    </PinnedClanScope>
  );
}
