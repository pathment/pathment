import { apiClient } from './api-client';
import { apiConfig } from '@/lib/config/api';
import type { TalkWatchProgress } from '@/components/shared/talks/WatchProgress';

// ── Task progress ───────────────────────────────────────────────────────────
export interface TaskProgressEntry {
  id: string;
  dateKey: string;
  note: string;
  minutesSpent: number | null;
  loggedAt: string;
  updatedAt: string;
  /** Filled in after the fact rather than written on the day. Shown, not hidden. */
  addedLate: boolean;
  /**
   * Who wrote this day. 'edorax' is MEASURED — read from what they actually
   * did on the course — and carries different weight from the mentee's own
   * account of a day, so the two are never shown as the same thing.
   * 'safestream' is measured too: the talks they played that day. The mentee
   * may write over it, and then the day is theirs.
   */
  source?: 'mentee' | 'edorax' | 'safestream';
}

export interface TaskProgressDay {
  dateKey: string;
  isToday: boolean;
  isFuture: boolean;
  /** Null means nothing was logged that day. The gaps are the signal, so they stay. */
  entry: TaskProgressEntry | null;
}

export interface TaskProgress {
  days: TaskProgressDay[];
  /** Whether the mentee may still write here. False once the task is with the mentor. */
  canLog: boolean;
  /** Why not, in words a mentee can read. Null while the log is open. */
  closedBecause: string | null;
  /** Days Edorax measured, which the mentee cannot write over or delete. */
  measuredDays?: string[];
  /** How much of each SafeStream talk was played. */
  watch?: TalkWatchProgress[];
  summary: {
    loggedDays: number;
    elapsedDays: number;
    /** The sentence a mentor reads, e.g. "logged 3 of 4 days". */
    label: string;
    lastNote: string | null;
    lastLoggedOn: string | null;
  };
}

export const menteeApi = {
  getAll: (filters?: { search?: string; page?: number; limit?: number; programId?: string; clanId?: string }) => {
    const params = new URLSearchParams();
    if (filters?.search) params.append('search', filters.search);
    // Narrowing only: the server intersects these with what the caller may
    // already see, so naming a programme cannot widen anything.
    if (filters?.programId) params.append('programId', filters.programId);
    if (filters?.clanId) params.append('clanId', filters.clanId);
    if (filters?.page) params.append('page', String(filters.page));
    if (filters?.limit) params.append('limit', String(filters.limit));
    const qs = params.toString();
    return apiClient.get(`${apiConfig.endpoints.mentees}${qs ? `?${qs}` : ''}`);
  },

  getById: (id: string) => {
    return apiClient.get(apiConfig.endpoints.menteeById(id));
  },

  // The logged-in mentee's own fairness read (My Progress).
  getMyProgress: () => apiClient.get('/mentee/progress'),

  // Daily check-in log.
  getDailyLog: () => apiClient.get('/mentee/daily-log'),
  // No date: the server decides which day this is, from the mentee's own
  // timezone. A client-supplied one used to be stored verbatim, streak and all.
  saveDailyLog: (data: { tasksDone: string[]; slotsDone?: string[]; note?: string }) =>
    apiClient.post('/mentee/daily-log', data),

  // ── Day-by-day progress on ONE task ──────────────────────────────────────
  // Writing here also logs the day in the daily log above, so the streak counts
  // work done where the work actually happens.
  getTaskProgress: (taskId: string) =>
    apiClient.get<{ data: TaskProgress }>(`/mentee/tasks/${taskId}/progress`),
  /** `dateKey` fills in a day that was missed; omit it and the server writes today. */
  logTaskProgress: (taskId: string, note: string, opts?: { minutesSpent?: number; dateKey?: string }) =>
    apiClient.post<{ data: { entry: TaskProgressEntry } }>(`/mentee/tasks/${taskId}/progress`, {
      note, minutesSpent: opts?.minutesSpent, dateKey: opts?.dateKey,
    }),
  removeTaskProgress: (taskId: string, dateKey: string) =>
    apiClient.delete(`/mentee/tasks/${taskId}/progress/${dateKey}`),

  // Is the signed-in user's mentee side paused? Powers the paused gate.
  getPauseState: () => apiClient.get('/mentee/pause-state'),

  // Live cohort-review video (self-report attendance).
  getActiveReview: () => apiClient.get('/mentee/review/active'),
  joinReview: (sessionId: string, talkSeconds?: number) => apiClient.post(`/mentee/review/${sessionId}/join`, talkSeconds != null ? { talkSeconds } : {}),
  leaveReview: (sessionId: string, seconds: number) => apiClient.post(`/mentee/review/${sessionId}/leave`, { seconds }),

  deleteUser: (id: string) => {
    return apiClient.delete(`/admin/users/${id}`);
  },

  suspendUser: (id: string) => {
    return apiClient.put(`/admin/users/${id}/suspend`, {});
  },

  unsuspendUser: (id: string) => {
    return apiClient.put(`/admin/users/${id}/unsuspend`, {});
  },
};
