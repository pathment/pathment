'use client';

import { talkPlaylistsApi, type TalkPlaylist, type TalkPlaylistDetail } from '@/lib/services/talk-playlists-api';
import { qk, useApiQuery, STALE } from '@/lib/query';

const EMPTY: TalkPlaylist[] = [];

/** Every playlist in the workspace's library, by name. */
export function useTalkPlaylists({ search = '', categoryId = '', enabled = true } = {}) {
  const { data, loading, error, refetch } = useApiQuery<TalkPlaylist[]>({
    queryKey: qk.talkPlaylists.list(search, categoryId),
    queryFn: () => talkPlaylistsApi.list({ search, categoryId: categoryId || undefined }),
    staleTime: STALE.short,
    errorMessage: 'Could not load playlists',
    enabled,
  });
  return { playlists: data ?? EMPTY, loading, error, refetch };
}

/** One playlist with its talks in order. */
export function useTalkPlaylist(id: string | null) {
  const { data, loading, error, refetch } = useApiQuery<TalkPlaylistDetail>({
    queryKey: qk.talkPlaylists.detail(id || ''),
    queryFn: () => talkPlaylistsApi.get(id as string),
    staleTime: STALE.short,
    errorMessage: 'Could not open this playlist',
    enabled: Boolean(id),
  });
  return { playlist: data ?? null, loading, error, refetch };
}
