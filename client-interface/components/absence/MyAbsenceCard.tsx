'use client';

import Link from 'next/link';
import { ArrowRight, HandCoins } from 'lucide-react';
import { useMyAbsenceCredits } from '@/lib/hooks/useAbsenceCredits';
import { workspacePath } from '@/lib/services/workspace-scope';
import { formatBalance } from '@/lib/utils/absence-credits';

/** One line per clan on the dashboard: credits left, and anything owed. Nothing when no clan uses this. */
export function MyAbsenceCard({ clanId }: { clanId?: string | null }) {
  const { data } = useMyAbsenceCredits();
  const clans = (data || []).filter((c) => !clanId || c.clanId === clanId);
  if (!clans.length) return null;
  return (
    <Link href={workspacePath('/mentee/absence-credits')} className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-4 hover:border-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <HandCoins className="h-5 w-5 shrink-0 text-brand-600" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        {clans.map((c) => {
          const owes = Object.keys(c.owed).length > 0;
          return (
            <p key={c.clanId} className="text-sm text-foreground">
              {clans.length > 1 && <span className="text-muted-foreground">{c.clanName}: </span>}
              {c.counting && <><span className="font-semibold">{c.creditsLeft}</span> of {c.settings.freeCredits} free absences left</>}
              {c.counting && owes && ' · '}
              {owes && <span className="font-semibold">{formatBalance(c.owed, 'to get back')}{Object.values(c.owed).some((n) => n > 0) && ' owed'}</span>}
              {c.payments.some((p) => p.status === 'waiting') && ', payment waiting for confirmation'}
              {!c.counting && !owes && 'Absence record'}
            </p>
          );
        })}
      </div>
      <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}
