import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { qk, useApiQuery, STALE } from '@/lib/query';
import { apiClient } from '@/lib/services/api-client';
import { apiConfig } from '@/lib/config/api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { programsApi } from '@/lib/services/program-api';
import { clanApi } from '@/lib/services/clan-api';
import { usePagination } from '@/lib/hooks/shared/usePagination';
import { useDebounce } from '@/lib/hooks/shared/useDebounce';

export type InviteStatusFilter = 'all' | 'active' | 'used' | 'expired' | 'revoked';

export type InviteRecord = {
  id: string;
  email: string;
  role: 'mentor' | 'mentee';
  expiresAt: string;
  usedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  inviter?: { firstName: string; lastName: string; email: string };
  usedByUser?: { firstName: string; lastName: string; email: string };
  program?: { id: string; name: string; pictureUrl?: string | null } | null;
  clan?: { id: string; name: string } | null;
};

export type CreatedInvite = {
  id: string;
  email: string;
  role: 'mentor' | 'mentee';
  expiresAt: string;
  createdAt: string;
  inviteUrl: string;
};

export type CsvRow = {
  email: string;
  role: string;
  /** Program name or id (required for mentees). */
  program?: string;
  /** Clan name or id (optional for mentees, required for mentors). */
  clan?: string;
};

export type BulkReport = {
  successCount: number;
  skippedCount: number;
  totalProcessed: number;
  successfulInvites: { email: string; role: string; program?: string; clan?: string }[];
  skippedInvites: { email: string; role: string; reason: string; program?: string; clan?: string }[];
};

export type PlacementOption = { id: string; name: string };
export type ClanOption = { id: string; name: string; programId: string };

export const MAX_CSV_SIZE = 5 * 1024 * 1024;

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const VALID_ROLES = ['mentor', 'mentee'];

export function isRowValid(row: CsvRow): boolean {
  return EMAIL_REGEX.test(row.email) && VALID_ROLES.includes(row.role);
}

export function parseCsvText(text: string): CsvRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];

  const header = lines[0].toLowerCase().replace(/\s/g, '');
  if (!header.includes('email') || !header.includes('role')) return [];

  const headerCols = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const emailIdx = headerCols.indexOf('email');
  const roleIdx = headerCols.indexOf('role');
  const programIdx = headerCols.indexOf('program');
  const clanIdx = headerCols.indexOf('clan');
  if (emailIdx === -1 || roleIdx === -1) return [];

  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const email = cols[emailIdx]?.toLowerCase() || '';
    const role = cols[roleIdx]?.toLowerCase() || '';
    const program = programIdx === -1 ? '' : (cols[programIdx] || '');
    const clan = clanIdx === -1 ? '' : (cols[clanIdx] || '');
    if (email || role) {
      rows.push({ email, role, program, clan });
    }
  }
  return rows;
}

export const CSV_TEMPLATE = 'email,role,program,clan\n' +
  'mentee@example.com,mentee,Data Engineering,Clan A\n' +
  'mentor@example.com,mentor,,Clan A\n';

interface PlacementOptions {
  programs: PlacementOption[];
  clans: ClanOption[];
}
interface InvitePage {
  invites: InviteRecord[];
  total?: number;
}

const NO_PLACEMENT: PlacementOptions = { programs: [], clans: [] };
const NO_INVITES: InviteRecord[] = [];

export function useInvites() {
  const [creating, setCreating] = useState(false);
  /** Id of the invite currently being resent (drives the per-row spinner). */
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [status, setStatus] = useState<InviteStatusFilter>('active');
  // Server-side filters + pagination (true totals come from the API, not the page).
  const pagination = usePagination({ initialPage: 1, initialLimit: 20 });
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 400);
  const [programFilter, setProgramFilter] = useState('');
  const [clanFilter, setClanFilter] = useState('');
  // Changing the program resets the clan (clans are program-scoped).
  const selectProgramFilter = useCallback((id: string) => { setProgramFilter(id); setClanFilter(''); }, []);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string>('');
  const [form, setForm] = useState({
    email: '',
    role: 'mentee' as 'mentor' | 'mentee',
    expiresInHours: 72,
    programId: '',
    clanId: '',
  });

  const { data: placement } = useApiQuery<PlacementOptions>({
    queryKey: qk.admin.placementOptions,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [pRes, cRes]: any[] = await Promise.all([
        programsApi.getAll().catch(() => null),
        clanApi.list().catch(() => null),
      ]);
      const pList = Array.isArray(pRes?.data) ? pRes.data : (pRes?.data?.programs ?? []);
      const cList = cRes?.data?.clans ?? [];
      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        programs: pList.map((p: any) => ({ id: p.id, name: p.name })),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        clans: cList.map((c: any) => ({ id: c.id, name: c.name, programId: c.programId })),
      };
    },
    staleTime: STALE.long,
  });

  const { programs, clans } = placement ?? NO_PLACEMENT;

  const [csvRows, setCsvRows] = useState<CsvRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [bulkSending, setBulkSending] = useState(false);
  const [bulkReport, setBulkReport] = useState<BulkReport | null>(null);
  const [csvFilter, setCsvFilter] = useState<'valid' | 'invalid' | 'all'>('valid');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: invitePage, loading, fetching, refetch } = useApiQuery<InvitePage>({
    queryKey: qk.admin.invites({
      status, limit: pagination.limit, offset: pagination.offset,
      search: debouncedSearch.trim(), programId: programFilter, clanId: clanFilter,
    }),
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response = await apiClient.get<any>(apiConfig.endpoints.adminInvites, {
        params: {
          status,
          limit: pagination.limit,
          offset: pagination.offset,
          ...(debouncedSearch.trim() && { search: debouncedSearch.trim() }),
          ...(programFilter && { programId: programFilter }),
          ...(clanFilter && { clanId: clanFilter }),
        },
      });
      return {
        invites: response?.data?.invites || response?.invites || [],
        total: response?.data?.total,
      };
    },
    errorMessage: 'Failed to load invites',
  });

  const invites = invitePage?.invites ?? NO_INVITES;
  // `fetching` covers background refreshes, which is exactly what the manual
  // refresh button used to track with its own flag.
  const refreshing = fetching && !loading;
  const fetchInvites = refetch;

  // The page total belongs to the pagination helper, not the query.
  const total = invitePage?.total;
  useEffect(() => {
    if (typeof total === 'number') pagination.setTotal(total);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  // Any filter change returns to page 1 (offset 0) so results aren't off-page.
  useEffect(() => {
    pagination.reset();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, debouncedSearch, programFilter, clanFilter]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.email) {
      toast.error('Email is required');
      return;
    }
    // The invite is the placement: mentees need a program, mentors need a clan.
    if (form.role === 'mentee' && !form.programId) {
      toast.error('Select a program for this mentee');
      return;
    }
    if (form.role === 'mentor' && !form.clanId) {
      toast.error('Select a clan for this mentor to lead');
      return;
    }

    try {
      setCreating(true);
      const payload = {
        email: form.email,
        role: form.role,
        expiresInHours: form.expiresInHours,
        programId: form.programId || undefined,
        clanId: form.clanId || undefined,
      };
      const response = await apiClient.post<any>(apiConfig.endpoints.adminInvites, payload);
      const invite: CreatedInvite | undefined = response?.data?.invite || response?.invite;

      if (!invite?.inviteUrl) {
        throw new Error('Invite URL was not returned');
      }

      setCreatedInviteUrl(invite.inviteUrl);
      toast.success('Invite created successfully');
      setForm((prev) => ({ ...prev, email: '', programId: '', clanId: '' }));
      await fetchInvites();
    } catch (error: any) {
      toast.error(extractApiErrorMessage(error, 'Failed to create invite'));
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Invite link copied');
    } catch {
      toast.error('Failed to copy link');
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await apiClient.post(apiConfig.endpoints.revokeAdminInvite(id));
      toast.success('Invite revoked');
      await fetchInvites();
    } catch (error: any) {
      toast.error(extractApiErrorMessage(error, 'Failed to revoke invite'));
    }
  };

  /**
   * Reissue an invite with the same email, role and placement - nothing to retype.
   * The server mints a new token (the old one is unrecoverable, it's stored hashed),
   * so any previously sent link stops working.
   */
  const handleResend = async (id: string) => {
    try {
      setResendingId(id);
      const response = await apiClient.post<{
        data?: { invite?: CreatedInvite };
        invite?: CreatedInvite;
      }>(apiConfig.endpoints.resendAdminInvite(id));
      const invite = response?.data?.invite || response?.invite;

      if (!invite?.inviteUrl) {
        throw new Error('Invite URL was not returned');
      }

      setCreatedInviteUrl(invite.inviteUrl);
      toast.success(`Invite resent to ${invite.email}`);

      // The row we resent from is now revoked and the replacement is active, so
      // under an "expired"/"revoked" filter both would vanish and it would look
      // like nothing happened. Move to Active, where the new invite actually is.
      if (status !== 'active' && status !== 'all') {
        setStatus('active');
      } else {
        await fetchInvites();
      }
    } catch (error: unknown) {
      toast.error(extractApiErrorMessage(error, 'Failed to resend invite'));
    } finally {
      setResendingId(null);
    }
  };

  const inviteCountLabel = useMemo(() => {
    const n = pagination.total;
    if (status === 'all') return `${n} invite${n === 1 ? '' : 's'}`;
    return `${n} ${status} invite${n === 1 ? '' : 's'}`;
  }, [pagination.total, status]);

  const handleFileSelected = (file: File) => {
    if (!file.name.endsWith('.csv')) {
      toast.error('Please upload a .csv file');
      return;
    }
    if (file.size > MAX_CSV_SIZE) {
      toast.error('File exceeds the 5MB size limit');
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const rows = parseCsvText(text);
      if (rows.length === 0) {
        toast.error('No valid rows found. Ensure the CSV has "email" and "role" columns.');
        return;
      }
      setCsvRows(rows);
      setBulkReport(null);
      toast.success(`${rows.length} rows parsed from CSV`);
    };
    reader.readAsText(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFileSelected(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFileSelected(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const updateCsvRow = (index: number, field: keyof CsvRow, value: string) => {
    setCsvRows((prev) =>
      prev.map((row, i) =>
        i === index ? { ...row, [field]: value } : row
      )
    );
  };

  const removeCsvRow = (index: number) => {
    setCsvRows((prev) => prev.filter((_, i) => i !== index));
  };

  const validRows = useMemo(() => csvRows.filter(isRowValid), [csvRows]);
  const invalidCount = csvRows.length - validRows.length;

  const filteredCsvRows = useMemo(() => {
    if (csvFilter === 'valid') return csvRows.map((r, i) => ({ ...r, _idx: i })).filter((r) => isRowValid(r));
    if (csvFilter === 'invalid') return csvRows.map((r, i) => ({ ...r, _idx: i })).filter((r) => !isRowValid(r));
    return csvRows.map((r, i) => ({ ...r, _idx: i }));
  }, [csvRows, csvFilter]);

  const handleBulkSend = async () => {
    if (validRows.length === 0) {
      toast.error('No valid rows to send');
      return;
    }

    try {
      setBulkSending(true);
      const response = await apiClient.post<any>(apiConfig.endpoints.bulkAdminInvites, {
        invites: validRows,
      });
      const report: BulkReport = response?.data?.report || response?.report;

      const clientSkippedRows = csvRows.filter(r => !isRowValid(r)).map(r => {
        let reason = 'Invalid format';
        if (!EMAIL_REGEX.test(r.email) && !VALID_ROLES.includes(r.role)) reason = 'Invalid email and role';
        else if (!EMAIL_REGEX.test(r.email)) reason = 'Invalid email';
        else if (!VALID_ROLES.includes(r.role)) reason = 'Invalid role';
        return { email: r.email, role: r.role, program: r.program, clan: r.clan, reason };
      });

      if (clientSkippedRows.length > 0) {
        report.skippedInvites = [...clientSkippedRows, ...(report.skippedInvites || [])];
        report.skippedCount = report.skippedInvites.length;
        report.totalProcessed = report.successCount + report.skippedCount;
      }

      setBulkReport(report);
      setCsvRows([]);
      toast.success(`${report.successCount} invites sent successfully`);
      await fetchInvites();
    } catch (error: any) {
      toast.error(extractApiErrorMessage(error, 'Bulk invite failed'));
    } finally {
      setBulkSending(false);
    }
  };

  return {
    loading,
    creating,
    refreshing,
    status,
    setStatus,
    invites,
    pagination,
    search,
    setSearch,
    programFilter,
    setProgramFilter: selectProgramFilter,
    clanFilter,
    setClanFilter,
    createdInviteUrl,
    form,
    setForm,
    programs,
    clans,
    csvRows,
    setCsvRows,
    isDragging,
    bulkSending,
    bulkReport,
    setBulkReport,
    csvFilter,
    setCsvFilter,
    fileInputRef,
    fetchInvites,
    handleCreateInvite,
    handleCopyLink,
    handleRevoke,
    handleResend,
    resendingId,
    inviteCountLabel,
    handleFileSelected,
    handleDrop,
    handleDragOver,
    handleDragLeave,
    handleFileInputChange,
    updateCsvRow,
    removeCsvRow,
    validRows,
    invalidCount,
    filteredCsvRows,
    handleBulkSend,
  };
}
