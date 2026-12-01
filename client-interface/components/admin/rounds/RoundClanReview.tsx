'use client';

import { useLayoutEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, UsersRound } from 'lucide-react';
import { useAuth } from '@/lib/context/AuthContext';
import { PinnedClanScope, type ClanLite } from '@/lib/context/ClanContext';
import { pinPortalScope } from '@/lib/services/portal-scope';
import { clanApi } from '@/lib/services/clan-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import type { RoundDetail } from '@/lib/services/round-api';
import { ClanReview } from '@/components/mentor/ClanReview';
import { EmptyState, panel, primaryBtn } from '@/components/admin/pools/poolUi';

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
 * Clan review is built on the clans you MENTOR, so the viewer has to be on the
 * round's mentor team. Rather than add them silently, the tab asks once.
 */
export function RoundClanReview({ data, onChange }: { data: RoundDetail; onChange: () => void }) {
  const { round } = data;
  const { user } = useAuth();
  const pathname = usePathname();
  const [joining, setJoining] = useState(false);

  const clan = useMemo<ClanLite>(
    () => ({ id: round.id, name: round.name, avatarUrl: round.avatarUrl, frozenAt: round.frozenAt, programId: round.programId }),
    [round.id, round.name, round.avatarUrl, round.frozenAt, round.programId],
  );
  const amMentor = Boolean(user?.id && (round.mentors || []).some((m) => m.id === user.id && m.status === 'active'));

  const join = async () => {
    if (!user?.id) return;
    setJoining(true);
    try {
      await clanApi.addMember(round.id, user.id, 'co_mentor');
      toast.success('You are on this round’s mentor team');
      onChange();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not add you to this round'));
    } finally {
      setJoining(false);
    }
  };

  if (!amMentor) {
    return (
      <section className={panel}>
        <EmptyState
          icon={UsersRound}
          title="Join the mentor team to review this round"
          text="Candidates are reviewed in clan review, which shows the clans you mentor. Join as a co-mentor to step through them, assign work and review what they hand in."
          action={(
            <button onClick={join} disabled={joining} className={primaryBtn}>
              {joining ? <Loader2 className="h-4 w-4 animate-spin" /> : <UsersRound className="h-4 w-4" />}
              Join as co-mentor
            </button>
          )}
        />
      </section>
    );
  }

  return <PinnedReview clan={clan} basePath={pathname} />;
}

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
      <ClanReview pinnedClanId={clan.id} basePath={basePath} keepParams={keep} />
    </PinnedClanScope>
  );
}
