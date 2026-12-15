'use client';

import { useAuth } from '@/lib/context/AuthContext';
import { useOrganization } from '@/lib/context/OrganizationContext';
import { qk, STALE, useApiQuery } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';

/** True when this workspace has the paid absence credits extra. */
export function useAbsenceCreditsEnabled(): boolean {
  const { overview } = useOrganization();
  return overview?.subscription?.plan?.features?.absenceCredits === true;
}

/** One clan, as its mentor sees it. Null for someone who may not handle its money. */
export function useMentorAbsenceCredits(clanId: string | null | undefined) {
  return useApiQuery({
    queryKey: qk.absence.mentor(clanId || ''),
    queryFn: async () => {
      const view = await absenceCreditsApi.mentor.view(clanId!);
      return view.canManage ? view : null;
    },
    enabled: Boolean(clanId),
    staleTime: STALE.short,
    errorMessage: 'Could not load absence credits',
  });
}

/** The signed-in mentee's balance in every clan that uses this. Empty when none does. */
export function useMyAbsenceCredits(enabled = true) {
  const { user } = useAuth();
  return useApiQuery({
    queryKey: qk.absence.mine(user?.id || ''),
    queryFn: absenceCreditsApi.mentee.view,
    enabled: enabled && Boolean(user?.id),
    staleTime: STALE.medium,
    errorMessage: 'Could not load your absence credits',
  });
}
