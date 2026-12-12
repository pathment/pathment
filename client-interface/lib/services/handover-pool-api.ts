import { apiClient } from './api-client';
import type { ClanCardData, ClanFit } from '@/lib/clans/suggest';
import type { MenteeProfile } from '@/lib/hooks/mentor/useMenteeProfile';

/**
 * The handover pool: mentees offered out of one clan and taken into another.
 *
 * Mentors and admins call the same endpoints. What comes back is decided by the
 * caller's own clans and programme scope on the server, so there is no admin
 * variant of any of these and a programme admin needs no special handling here.
 */

export type HandoverReason =
  | 'program_closed' | 'mentor_leaving' | 'capacity' | 'fit' | 'mentee_request' | 'other';

export interface PoolEntry {
  id: string;
  menteeId: string;
  status: 'open' | 'claimed' | 'withdrawn';
  reason: HandoverReason | null;
  handoverNote: string | null;
  /** How long this offer has been sitting. The number the admin view sorts on. */
  waitingDays: number;
  createdAt: string;
  claimedAt: string | null;
  mentee: { id: string; name: string; email: string; avatarUrl: string | null } | null;
  pushedBy: string;
  pushedByName: string | null;
  fromClan: { id: string; name: string; kind: string; frozen: boolean } | null;
  claimedClan: { id: string; name: string } | null;
  program: { id: string; name: string } | null;
  /** What a puller would inherit — the reason to take this one. */
  work: {
    tasks: number;
    completed: number;
    lastActiveAt: string | null;
    roadmaps: {
      id: string;
      name: string;
      tasks: number;
      completed: number;
      recentTasks: { id: string; title: string; status: string }[];
    }[];
    customTasks: { id: string; title: string; status: string }[];
  };
  canWithdraw: boolean;
  carried: { tasks?: number; submissions?: number; feedback?: number; progress?: number };
}

/**
 * A clan someone may pull into — the shared clan card (lib/clans/suggest)
 * plus this pool's own availability.
 */
export interface ClaimableClan extends ClanCardData {
  programId: string | null;
  programName: string | null;
  programStatus: string | null;
  kind: 'cohort' | 'standing';
  available: boolean;
  unavailableReason: string | null;
  /** Attending mentees — what the system balances on. Paused still hold a seat. */
  activeMentees: number;
  pausedMentees: number;
  status: 'active' | 'inactive' | 'archived';
  /** Works normally, but the system never suggests it for new mentees. */
  inactive: boolean;
  hasLead: boolean;
  maxMentees: number | null;
  full: boolean;
}

/** The system's proposed home for one open offer. */
export interface PoolSuggestion {
  entryId: string;
  menteeId: string;
  menteeName: string;
  fromClan: { id: string; name: string } | null;
  toClanId: string;
  toClanName: string;
  reason: string;
  menteeGender?: string | null;
  /** How the suggested clan fits them (level, gender). */
  fit?: ClanFit | null;
}

export interface PoolSuggestions {
  suggestions: PoolSuggestion[];
  unplaced: { entryId: string; menteeId?: string; menteeName: string; reason: string }[];
}

export interface PoolOverview {
  open: number;
  waitingTooLong: number;
  oldestDays: number;
  byProgram: { programId: string | null; programName: string; open: number; oldestDays: number }[];
  entries: PoolEntry[];
  recentlyClaimed: PoolEntry[];
  recentlyWithdrawn: PoolEntry[];
}

/* ── Move clans: a whole clan's mentees, with their work, into another clan ── */

/** A clan on the move screen: the shared card, plus whether people may be moved INTO it. */
export interface MovableClan extends ClanCardData {
  frozen?: boolean;
  programClosed?: boolean;
  canReceive: boolean;
  receiveProblem: string | null;
}

export interface ClanMoveOptions {
  /** Holds clan.merge across the whole workspace. */
  unrestricted: boolean;
  /** May create the clan to move into (needs a programme picked). */
  canCreateClan: boolean;
  /** The standard reason the moved mentees are emailed, to prefill the message. */
  defaultMessage?: string;
  /** Who could lead a new clan: the mentors already working in these clans. */
  mentors: { id: string; firstName: string; lastName: string; email: string; profilePictureUrl: string | null }[];
  programs: { id: string; name: string; closed: boolean }[];
  clans: MovableClan[];
}

export interface MovingMentee {
  id: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  gender: 'female' | 'male' | null;
  suspended: boolean;
  /** Paused in every clan they are leaving. */
  paused: boolean;
  clanIds: string[];
  /** Finished and unfinished tasks that come with them. */
  done: number;
  open: number;
}

export interface ClanMovePreview {
  programId: string;
  sources: { id: string; name: string; kind: string; frozen: boolean }[];
  mentees: MovingMentee[];
  mentors: { id: string; name: string; avatarUrl: string | null; role: string }[];
  group: { size: number; gender: 'female' | 'male' | null; female: number; male: number; unknown: number; openTasks: number; doneTasks: number };
  suggestedClanId: string | null;
  suggestedReason: string | null;
  targets: MovableClan[];
}

export interface ClanMove {
  id: string;
  status: 'running' | 'done' | 'failed' | 'interrupted';
  progress: { done?: number; total?: number; failed?: number };
  error: string | null;
  fromClans: { id: string; name: string }[];
  toClan: { id: string; name: string } | null;
  menteeIds: string[] | null;
  withMentors: boolean;
  startedBy: { id: string; name: string } | null;
  createdAt: string;
  finishedAt: string | null;
  totals: {
    moved: number; failed: number; tasks: number; submissions: number; feedback: number; files: number;
    roadmaps: number; logs: number; retired: number; leftBehind: number; mentorsAdded: string[];
  } | null;
  failures: { name: string; error: string }[];
}

export interface StartClanMove {
  fromClanIds: string[];
  toClanId?: string | null;
  newClan?: { name: string; leadMentorId?: string | null; tags?: string[] } | null;
  /** A chosen few; leave out to move everybody. */
  menteeIds?: string[] | null;
  /** Add the source clans' mentors to the target as co-mentors (default on). */
  withMentors?: boolean;
  /** Why, as the moved mentees' email says it. Blank = the standard reason. */
  message?: string | null;
}

export const clanMoveApi = {
  options: (programId?: string | null) =>
    apiClient
      .get<{ data: ClanMoveOptions }>(`/handover-pool/clan-moves/options${programId ? `?programId=${programId}` : ''}`)
      .then((r) => r.data),

  preview: (fromClanIds: string[]) =>
    apiClient
      .post<{ data: ClanMovePreview }>('/handover-pool/clan-moves/preview', { fromClanIds })
      .then((r) => r.data),

  /** Starts it and answers at once; poll `get` until it is no longer running. */
  start: (input: StartClanMove) =>
    apiClient.post<{ data: ClanMove }>('/handover-pool/clan-moves', input).then((r) => r.data),

  get: (id: string) =>
    apiClient.get<{ data: ClanMove }>(`/handover-pool/clan-moves/${id}`).then((r) => r.data),

  list: () =>
    apiClient.get<{ data: { moves: ClanMove[] } }>('/handover-pool/clan-moves').then((r) => r.data.moves),
};

export const handoverPoolApi = {
  list: (params: { programId?: string | null; status?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.programId) qs.set('programId', params.programId);
    if (params.status) qs.set('status', params.status);
    return apiClient
      .get<{ data: { entries: PoolEntry[] } }>(`/handover-pool?${qs.toString()}`)
      .then((r) => r.data.entries);
  },

  overview: (programId?: string | null) =>
    apiClient
      .get<{ data: PoolOverview }>(`/handover-pool/overview${programId ? `?programId=${programId}` : ''}`)
      .then((r) => r.data),

  claimableClans: () =>
    apiClient
      .get<{ data: { clans: ClaimableClan[] } }>('/handover-pool/claimable-clans')
      .then((r) => r.data.clans),

  profile: (entryId: string) =>
    apiClient
      .get<{ data: { profile: MenteeProfile } }>(`/handover-pool/${entryId}/profile`)
      .then((r) => r.data.profile),

  /** Offer one mentee out of a clan. Nothing moves until somebody claims it. */
  push: (input: { menteeId: string; clanId: string; reason?: HandoverReason; handoverNote?: string }) =>
    apiClient.post<{ data: { entry: PoolEntry; alreadyOpen: boolean } }>('/handover-pool/push', input)
      .then((r) => r.data),

  /** Offer every mentee in a clan — the closing-cohort case. */
  /**
   * Offer a chosen set. Each item carries its own clan, because the selection
   * can span clans and a mentee can belong to more than one.
   */
  pushMany: (input: {
    mentees: { menteeId: string; clanId: string }[];
    reason?: HandoverReason;
    handoverNote?: string;
  }) =>
    apiClient
      .post<{ data: { pushed: number; alreadyOffered: number; failed: number; total: number } }>(
        '/handover-pool/push-many',
        input,
      )
      .then((r) => r.data),

  pushClan: (input: { clanId: string; reason?: HandoverReason; handoverNote?: string }) =>
    apiClient
      .post<{ data: { pushed: number; skipped: number; total: number } }>('/handover-pool/push-clan', input)
      .then((r) => r.data),

  /**
   * Take them into one of your clans, with their work.
   *
   * Conflicts here are expected rather than exceptional — two mentors reaching
   * for the same person is the normal case when a cohort closes — so callers
   * should show the rejection as news ("somebody got there first"), not as an
   * error the user did something wrong to cause.
   */
  claim: (entryId: string, toClanId: string) =>
    apiClient
      .post<{ data: { carried: Record<string, number>; freshStart: boolean } }>(
        `/handover-pool/${entryId}/claim`, { toClanId },
      )
      .then((r) => r.data),

  /**
   * A proposed clan for every open offer: the active clan with the fewest
   * active (non-paused) mentees. Inactive clans are never proposed.
   */
  suggestions: (programId?: string | null) =>
    apiClient
      .get<{ data: PoolSuggestions }>(`/handover-pool/suggestions${programId ? `?programId=${programId}` : ''}`)
      .then((r) => r.data),

  /** Apply several placements at once — the one-click "place all". */
  claimMany: (placements: { entryId: string; toClanId: string }[]) =>
    apiClient
      .post<{ data: { placed: number; failed: number; total: number; failures: { entryId: string; error: string }[] } }>(
        '/handover-pool/claim-many', { placements },
      )
      .then((r) => r.data),

  withdraw: (entryId: string) =>
    apiClient.post(`/handover-pool/${entryId}/withdraw`, {}),
};
