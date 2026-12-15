'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { qk, useApiQuery, useInvalidate } from '@/lib/query';
import { clanApi, type PublicJoinState } from '@/lib/services/clan-api';
import { usePagination } from '@/lib/hooks/shared/usePagination';
import { useDebounce } from '@/lib/hooks/shared/useDebounce';
import { extractApiErrorMessage } from '@/lib/utils/api-error';

export interface ClanMembershipRow {
  id: string;
  userId: string;
  role: 'lead_mentor' | 'co_mentor' | 'mentee' | 'core_team';
  status: string;
  user?: { id: string; firstName: string; lastName: string; email: string; role: string; profilePictureUrl?: string | null };
  /** Only sent to someone who can change the clan's members. */
  gender?: 'female' | 'male' | null;
}

export interface Clan {
  avatarUrl?: string | null;
  id: string;
  name: string;
  description?: string;
  whatsappGroupLink?: string | null;
  status: string;
  /** 'cohort' | 'standing' | 'pool' (a selection round). */
  kind?: string;
  tags: string[];
  levelLabel?: string | null;
  /** Cohort level keys this clan serves (empty = any level). */
  levels?: string[];
  /** Countries this clan serves (empty = any country). */
  countries?: string[];
  maxMentees: number;
  programId: string;
  program?: { id: string; name: string; pictureUrl?: string | null };
  leadMentor?: { id: string; firstName: string; lastName: string } | null;
  memberships?: ClanMembershipRow[];
  /** Active-member counts from the paginated list endpoint. */
  menteeCount?: number;
  mentorCount?: number;
  /** Admin granted public-joining permission (lead may generate a link). */
  publicJoinAllowed?: boolean;
  /** Lead has an enabled public joining link. */
  publicJoinEnabled?: boolean;
}

export interface UseAdminClansReturn {
  clans: Clan[];
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  pagination: ReturnType<typeof usePagination>;
  search: string;
  setSearch: (v: string) => void;
  programFilter: string;
  setProgramFilter: (v: string) => void;
  /** Type, status, size and sort. Empty values mean "all" (sort: by type). */
  filters: ClanDirectoryFilters;
  setFilter: (key: keyof ClanDirectoryFilters, value: string) => void;
  clearFilters: () => void;
  selected: Set<string>;
  selectedCount: number;
  allVisibleSelected: boolean;
  bulkBusy: boolean;
  toggleOne: (id: string) => void;
  toggleAllVisible: () => void;
  clearSelected: () => void;
  applyBulkPublicJoinAccess: (allowed: boolean) => Promise<void>;
}

/**
 * Server-side clan list for the admin page: search (name/program/lead-mentor/tag)
 * + program filter + pagination, all enforced (and capped) on the backend so the
 * full table is never shipped to the browser. Grows safely with the org.
 */
interface ClanPage { clans: Clan[]; total: number | null }

export interface ClanDirectoryFilters {
  kind: string;
  status: string;
  mentees: string;
  mentors: string;
  sort: string;
}

export const NO_CLAN_FILTERS: ClanDirectoryFilters = { kind: '', status: '', mentees: '', mentors: '', sort: '' };

/** The page sizes TablePagination offers; the first is the default. */
export const CLAN_PAGE_SIZES = [10, 20, 50, 100];

const EMPTY: ClanPage = { clans: [], total: null };

export function useAdminClans(): UseAdminClansReturn {
  const invalidate = useInvalidate();
  // The default must be one of the sizes the selector offers, or "Rows per
  // page" shows nothing selected (it was 12, against 10/20/50/100).
  const pagination = usePagination({ initialPage: 1, initialLimit: CLAN_PAGE_SIZES[0] });
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 400);
  const [programFilter, setProgramFilter] = useState('');
  const [filters, setFilters] = useState<ClanDirectoryFilters>(NO_CLAN_FILTERS);
  const setFilter = useCallback((key: keyof ClanDirectoryFilters, value: string) => {
    setFilters((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  }, []);
  const clearFilters = useCallback(() => {
    setFilters(NO_CLAN_FILTERS);
    setProgramFilter('');
    setSearch('');
  }, []);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const { data, loading, error, refetch } = useApiQuery<ClanPage>({
    queryKey: qk.admin.clanList(pagination.page, pagination.limit, debouncedSearch.trim(), programFilter, { ...filters }),
    queryFn: async () => {
      const res = await clanApi.list({
        page: pagination.page,
        limit: pagination.limit,
        ...(debouncedSearch.trim() && { search: debouncedSearch.trim() }),
        ...(programFilter && { programId: programFilter }),
        ...(filters.kind && { kind: filters.kind }),
        ...(filters.status && { status: filters.status }),
        ...(filters.mentees && { mentees: filters.mentees as 'none' | 'few' | 'many' }),
        ...(filters.mentors && { mentors: filters.mentors as 'none' | 'one' | 'several' }),
        ...(filters.sort && { sort: filters.sort }),
      });
      return { clans: res?.data?.clans ?? [], total: res?.data?.total ?? null };
    },
    errorMessage: 'Failed to load clans',
  });

  const clans = data?.clans ?? EMPTY.clans;

  // The page total belongs to the pagination helper, not the query, so it is
  // synced here rather than written from inside queryFn.
  const total = data?.total ?? null;
  useEffect(() => {
    if (typeof total === 'number') pagination.setTotal(total);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  // Any filter change returns to page 1.
  useEffect(() => {
    pagination.reset();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, programFilter, filters]);

  useEffect(() => {
    const visible = new Set(clans.map((c) => c.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [clans]);

  const allVisibleSelected = clans.length > 0 && clans.every((c) => selected.has(c.id));
  const selectedCount = selected.size;

  const toggleOne = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      clans.forEach((c) => {
        if (allVisibleSelected) next.delete(c.id);
        else next.add(c.id);
      });
      return next;
    });
  }, [allVisibleSelected, clans]);

  const clearSelected = useCallback(() => setSelected(new Set()), []);

  const applyBulkPublicJoinAccess = useCallback(async (allowed: boolean) => {
    if (!selected.size) return;
    setBulkBusy(true);
    try {
      const result = await clanApi.bulkSetPublicJoinAccess({
        clanIds: [...selected],
        allowed,
      });
      toast.success(
        allowed
          ? `Public joining allowed for ${result.updated} clan${result.updated === 1 ? '' : 's'}`
          : `Public joining removed for ${result.updated} clan${result.updated === 1 ? '' : 's'}`
      );
      setSelected(new Set());
      await invalidate(qk.admin.clans, qk.clan.all);
    } catch (err) {
      toast.error(extractApiErrorMessage(err, 'Could not update public joining access'));
    } finally {
      setBulkBusy(false);
    }
  }, [invalidate, selected]);

  return {
    clans,
    loading,
    error,
    refetch,
    pagination,
    search,
    setSearch,
    programFilter,
    setProgramFilter,
    filters,
    setFilter,
    clearFilters,
    selected,
    selectedCount,
    allVisibleSelected,
    bulkBusy,
    toggleOne,
    toggleAllVisible,
    clearSelected,
    applyBulkPublicJoinAccess,
  };
}

export interface UseAdminClanPublicJoinReturn {
  publicJoin: PublicJoinState | null;
  publicJoinLoading: boolean;
  publicJoinBusy: boolean;
  loadPublicJoin: () => Promise<PublicJoinState | null>;
  savePublicJoinAccess: (allowed: boolean) => Promise<boolean>;
}

/** Admin drawer: allow/revoke public joining only (lead sets the join window). */
export function useAdminClanPublicJoin(clanId: string): UseAdminClanPublicJoinReturn {
  const invalidate = useInvalidate();
  const queryClient = useQueryClient();
  const [publicJoinBusy, setPublicJoinBusy] = useState(false);

  const { data: publicJoin = null, loading: publicJoinLoading, refetch } = useApiQuery<PublicJoinState | null>({
    queryKey: qk.clan.publicJoin(clanId),
    queryFn: () => clanApi.getPublicJoinState(clanId).catch(() => null),
    enabled: !!clanId,
  });

  const loadPublicJoin = useCallback(async () => {
    await refetch();
    return null;
  }, [refetch]);

  const savePublicJoinAccess = useCallback(async (allowed: boolean) => {
    setPublicJoinBusy(true);
    try {
      const next = await clanApi.setPublicJoinAccess(clanId, { allowed });
      queryClient.setQueryData(qk.clan.publicJoin(clanId), next);
      toast.success(allowed ? 'Public joining access granted' : 'Public joining access removed');
      await invalidate(qk.admin.clans);
      return true;
    } catch (err) {
      toast.error(extractApiErrorMessage(err, 'Could not update public joining access'));
      return false;
    } finally {
      setPublicJoinBusy(false);
    }
  }, [clanId, invalidate, queryClient]);

  return {
    publicJoin,
    publicJoinLoading,
    publicJoinBusy,
    loadPublicJoin,
    savePublicJoinAccess,
  };
}
