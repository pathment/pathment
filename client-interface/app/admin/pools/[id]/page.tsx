'use client';

import { use, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { workspacePath } from '@/lib/services/workspace-scope';
import { poolApi } from '@/lib/services/pool-api';

/**
 * The old pool screens are gone; this is where their links land.
 *
 * A selection round is a clan now, and running two shapes of the same thing
 * side by side is what left an admin on a screen with no mentors, no requests
 * for more time and one fixed deadline for everybody — wondering why the
 * product was missing features it has. A pool that was migrated goes to its
 * round; anything else goes back to the list.
 */
export default function RetiredPoolPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();

  useEffect(() => {
    let live = true;
    poolApi.get(id)
      .then((d) => {
        const movedTo = (d?.pool?.settings as { migratedToClanId?: string } | undefined)?.migratedToClanId;
        if (!live) return;
        router.replace(workspacePath(movedTo ? `/admin/pools/rounds/${movedTo}` : '/admin/pools'));
      })
      .catch(() => { if (live) router.replace(workspacePath('/admin/pools')); });
    return () => { live = false; };
  }, [id, router]);

  return (
    <div className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" /> Taking you to the round…
    </div>
  );
}
