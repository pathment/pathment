'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ExternalLink, Loader2 } from 'lucide-react';
import { useAuth } from '@/lib/context/AuthContext';
import { clanApi } from '@/lib/services/clan-api';
import { workspacePath } from '@/lib/services/workspace-scope';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import type { RoundDetail } from '@/lib/services/round-api';

/**
 * Open THIS round in clan review — the mentor screen, not a copy of it.
 *
 * A round is a clan, and reviewing one person after another is the same job
 * whichever kind of clan it is, so the round sends you to that screen rather
 * than growing a second one beside it. Two screens doing one job is how they
 * drift, and the round has already lost that argument once.
 *
 * The catch, and the reason this button does more than navigate: clan review
 * resolves its roster from the clans you MENTOR. Both live rounds carry no
 * mentors at all — the migration had none to copy, because an old pool had no
 * mentor roster — so for everybody the screen is empty and the round is not
 * even in the clan picker. So if you are not on it yet, this puts you on it
 * as a co-mentor first, which is the thing that was actually missing.
 */
export function OpenClanReview({ data, onChange }: { data: RoundDetail; onChange: () => void }) {
  const { round } = data;
  const router = useRouter();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);

  const mentors = round.mentors || [];
  const amMentor = Boolean(user?.id && mentors.some((m) => m.id === user.id));
  const go = () => router.push(workspacePath(`/mentor/review?clan=${round.id}`));

  const joinAndGo = async () => {
    if (!user?.id) return;
    setBusy(true);
    try {
      await clanApi.addMember(round.id, user.id, 'co_mentor');
      toast.success('You are a reviewer on this round now');
      onChange();
      go();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not put you on this round'));
      setBusy(false);
    }
  };

  if (amMentor) {
    return (
      <button
        onClick={go}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
      >
        Open clan review <ExternalLink className="h-3.5 w-3.5" />
      </button>
    );
  }

  return (
    <button
      onClick={joinAndGo}
      disabled={busy}
      title="Clan review shows the clans you mentor, so this puts you on the round first"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
      Review this round
    </button>
  );
}
