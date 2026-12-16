'use client';

import { useCallback, useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { talksApi, type TalkItem, type TalkCategory } from '@/lib/services/talks-api';
import { qk, useApiQuery, STALE } from '@/lib/query';

export interface UseTalksOptions {
  search?: string;
  categoryId?: string;
}

export interface TalksResponseData {
  talks: TalkItem[];
  pagination: {
    limit: number;
    offset: number;
    totalItems: number;
    hasMore: boolean;
  };
}

const PAGE = 24;
const EMPTY_CATEGORIES: TalkCategory[] = [];

export function useTalks({ search = '', categoryId = '' }: UseTalksOptions = {}) {
  // A page at a time: one playlist can bring in hundreds of talks.
  const query = useInfiniteQuery({
    queryKey: qk.mentor.talks(search, categoryId),
    queryFn: async ({ pageParam }): Promise<TalksResponseData> =>
      (await talksApi.list({ search, categoryId: categoryId || undefined, limit: PAGE, offset: pageParam })).data,
    initialPageParam: 0,
    getNextPageParam: (last) => (last.pagination.hasMore ? last.pagination.offset + last.pagination.limit : undefined),
    staleTime: STALE.short,
  });
  const queryRefetch = query.refetch;
  const refetch = useCallback(async () => { await queryRefetch(); }, [queryRefetch]);
  // A talk added while somebody pages can appear on two pages.
  const talks = useMemo(
    () => [...new Map((query.data?.pages ?? []).flatMap((p) => p.talks).map((t) => [t.id, t])).values()],
    [query.data],
  );

  const {
    data: categoriesData,
    loading: categoriesLoading,
    refetch: refetchCategories
  } = useApiQuery<TalkCategory[]>({
    queryKey: qk.mentor.talkCategories,
    queryFn: async () => (await talksApi.listCategories())?.data?.categories ?? [],
    staleTime: STALE.medium,
    errorMessage: 'Failed to load categories',
  });

  return {
    talks,
    hasMore: query.hasNextPage,
    loadMore: query.fetchNextPage,
    loadingMore: query.isFetchingNextPage,
    categories: categoriesData ?? EMPTY_CATEGORIES,
    loading: query.isPending,
    categoriesLoading,
    error: query.error ? extractApiErrorMessage(query.error, 'Failed to load talks') : null,
    refetch,
    refetchCategories,
  };
}

export type { TalkItem, TalkCategory } from '@/lib/services/talks-api';
