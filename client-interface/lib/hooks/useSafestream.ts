'use client';

import { safestreamApi, type SafestreamSeries, type SafestreamVideo } from '@/lib/services/safestream-api';
import type { TalkCategory } from '@/lib/services/talks-api';
import { qk, useApiQuery, STALE } from '@/lib/query';

const NO_VIDEOS: SafestreamVideo[] = [];
const NO_SERIES: SafestreamSeries[] = [];

/** SafeStream videos for these words, or some of everything without any. */
export function useSafestreamVideos(search: string, enabled = true) {
  const { data, loading, error } = useApiQuery<SafestreamVideo[]>({
    queryKey: qk.mentor.safestreamVideos(search),
    queryFn: () => safestreamApi.videos(search),
    staleTime: STALE.short,
    errorMessage: 'Could not reach SafeStream',
    enabled,
  });
  return { videos: data ?? NO_VIDEOS, loading, error };
}

export function useSafestreamSeries(search: string) {
  const { data, loading, error } = useApiQuery<SafestreamSeries[]>({
    queryKey: qk.talkPlaylists.safestream(search),
    queryFn: () => safestreamApi.series(search),
    staleTime: STALE.short,
    errorMessage: 'Could not reach SafeStream',
  });
  return { series: data ?? NO_SERIES, loading, error };
}

/** The library topic with the same name as SafeStream's, if there is one. */
export const matchingTopic = (categories: TalkCategory[], topic: string | null) =>
  categories.find((c) => c.name.trim().toLowerCase() === topic?.trim().toLowerCase())?.id;
