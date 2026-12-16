/* eslint-disable @next/next/no-img-element */
'use client';

import { ListVideo, Loader2 } from 'lucide-react';
import { playlistSummary, type TalkPlaylist } from '@/lib/services/talk-playlists-api';

export function PlaylistsGrid({ playlists, loading, error, filtered, canAdd, onOpen, onAdd }: {
  playlists: TalkPlaylist[];
  loading: boolean;
  error: string | null;
  /** A search or topic is on, so an empty list is not an empty library. */
  filtered: boolean;
  canAdd: boolean;
  onOpen: (id: string) => void;
  onAdd: () => void;
}) {
  if (loading) {
    return <div className="flex justify-center py-20" role="status"><Loader2 className="h-7 w-7 animate-spin text-brand-600" aria-label="Loading playlists" /></div>;
  }
  if (error) return <p className="rounded-2xl border border-border bg-card py-16 text-center text-sm text-muted-foreground">{error}</p>;
  if (!playlists.length) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card py-16 text-center">
        <ListVideo className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
        <p className="text-muted-foreground">{filtered ? 'No playlists match.' : 'No playlists yet.'}</p>
        {canAdd && !filtered && <button type="button" onClick={onAdd} className="mt-3 text-sm font-medium text-brand-600 hover:underline dark:text-brand-400">Add the first one</button>}
      </div>
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {playlists.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onOpen(p.id)}
          className="flex flex-col overflow-hidden rounded-3xl border border-border bg-card text-left transition-shadow hover:border-brand-300 hover:shadow-md dark:hover:border-brand-600"
        >
          <span className="relative block aspect-video w-full bg-muted">
            {p.thumbnailUrl
              ? <img src={p.thumbnailUrl} alt="" className="h-full w-full object-cover" />
              : <span className="flex h-full items-center justify-center text-muted-foreground"><ListVideo className="h-10 w-10" /></span>}
            <span className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-2 py-0.5 text-[11px] font-semibold text-white">
              <ListVideo className="h-3 w-3" /> {p.talkCount}
            </span>
          </span>
          <span className="flex flex-1 flex-col gap-1 p-5">
            <span className="line-clamp-2 font-semibold text-foreground">{p.title}</span>
            <span className="text-xs text-muted-foreground">{[p.category?.name, playlistSummary(p)].filter(Boolean).join(' · ')}</span>
            {p.watchedCount > 0 && <span className="text-xs font-medium text-emerald-600">{p.watchedCount} of {p.talkCount} watched</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
