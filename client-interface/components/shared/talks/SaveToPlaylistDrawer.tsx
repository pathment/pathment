'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { ListVideo, Loader2 } from 'lucide-react';
import { Drawer } from '@/components/shared/Drawer';
import { useTalkPlaylists } from '@/lib/hooks/useTalkPlaylists';
import { qk, useInvalidate } from '@/lib/query';
import { playlistSummary, talkPlaylistsApi } from '@/lib/services/talk-playlists-api';
import type { TalkItem } from '@/lib/services/talks-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

/** Add one talk to the end of a playlist the viewer may change. */
export function SaveToPlaylistDrawer({ talk, onClose }: { talk: TalkItem; onClose: () => void }) {
  const { playlists, loading, error } = useTalkPlaylists();
  const [saving, setSaving] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const mine = playlists.filter((p) => p.canManage);

  const save = async (id: string, title: string) => {
    setSaving(id);
    try {
      await talkPlaylistsApi.addTalk(id, talk.id);
      await invalidate(qk.talkPlaylists.all);
      toast.success(`Saved to ${title}`);
      onClose();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save to that playlist'));
      setSaving(null);
    }
  };

  return (
    <Drawer open onClose={onClose} title="Save to playlist" subtitle={talk.title}>
      {loading ? (
        <div className="flex justify-center py-10" role="status"><Loader2 className="h-5 w-5 animate-spin text-brand-600" aria-label="Loading playlists" /></div>
      ) : error ? <p className="text-sm text-rose-600">{error}</p> : mine.length === 0 ? (
        <p className="text-sm text-muted-foreground">You have no playlists yet. Add one from the Playlists tab.</p>
      ) : (
        <ul className="space-y-1">
          {mine.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={saving !== null}
                onClick={() => save(p.id, p.title)}
                className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-muted disabled:opacity-60"
              >
                {saving === p.id ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-brand-600" /> : <ListVideo className="h-4 w-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{p.title}</span>
                  <span className="text-xs text-muted-foreground">{playlistSummary(p)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
