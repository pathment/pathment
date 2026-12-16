import { apiClient } from './api-client';
import type {
  AbsenceAccess, AbsenceEvent, AbsenceLimit, AbsencePersonDetail, AbsenceWorkspace,
  AdminAbsenceView, EarlierAbsences, MentorAbsenceView, MyAbsenceClan, SettleInput,
} from '@/lib/types/absence-credits';

type Envelope<T> = { data: T };
const data = <T>(response: Envelope<T>) => response.data;

const mentor = '/mentor/absence-credits';
const admin = '/admin/absence-credits';
const adminPerson = (clanId: string, menteeId: string) => `${admin}/clans/${clanId}/people/${menteeId}`;

/** Absence credits and fines. Every amount is in minor units. */
export const absenceCreditsApi = {
  mentor: {
    view: (clanId: string) => apiClient.get<Envelope<MentorAbsenceView>>(mentor, { params: { clanId } }).then(data),
    enable: (clanId: string) => apiClient.post(`${mentor}/enable`, { clanId }),
    disable: (clanId: string) => apiClient.post(`${mentor}/disable`, { clanId }),
    saveSettings: (clanId: string, input: { fineMinor: number; currency: string; freeCredits: number }) =>
      apiClient.put(`${mentor}/settings`, { clanId, ...input }),
    earlier: (clanId: string, from: string) =>
      apiClient.get<Envelope<EarlierAbsences>>(`${mentor}/earlier`, { params: { clanId, from } }).then(data),
    addEarlier: (clanId: string, input: { from: string; expectedCount: number; expectedMinor: number }) =>
      apiClient.post(`${mentor}/earlier`, { clanId, ...input }),
    person: (clanId: string, menteeId: string) =>
      apiClient.get<Envelope<AbsencePersonDetail>>(`${mentor}/people/${menteeId}`, { params: { clanId } }).then(data),
    settle: (clanId: string, menteeId: string, input: SettleInput) =>
      apiClient.post(`${mentor}/people/${menteeId}/settle`, { clanId, ...input }),
    waive: (clanId: string, menteeId: string, input: { chargeIds: string[]; reason: string }) =>
      apiClient.post(`${mentor}/people/${menteeId}/waive`, { clanId, ...input }),
    decideLeave: (clanId: string, id: string, approved: boolean) =>
      apiClient.post(`${mentor}/leave/${id}/decide`, { clanId, approved }),
  },
  mentee: {
    view: () => apiClient.get<Envelope<{ clans: MyAbsenceClan[] }>>('/mentee/absence-credits').then((r) => r.data.clans),
    requestLeave: (input: { clanId: string; sessionDate: string; reason: string }) =>
      apiClient.post('/mentee/absence-credits/leave', input),
    cancelLeave: (id: string) => apiClient.delete(`/mentee/absence-credits/leave/${id}`),
  },
  admin: {
    view: (params: { from?: string; to?: string }) =>
      apiClient.get<Envelope<AdminAbsenceView>>(admin, { params }).then(data),
    activity: (before?: string) =>
      apiClient.get<Envelope<{ events: AbsenceEvent[]; more: boolean }>>(`${admin}/activity`, { params: before ? { before } : {} }).then(data),
    limits: () => apiClient.get<Envelope<{ limits: AbsenceLimit[] }>>(`${admin}/limits`).then((r) => r.data.limits),
    saveLimits: (limits: Record<string, number>) => apiClient.put(`${admin}/limits`, { limits }),
    person: (clanId: string, menteeId: string) =>
      apiClient.get<Envelope<AbsencePersonDetail>>(adminPerson(clanId, menteeId)).then(data),
    settle: (clanId: string, menteeId: string, input: SettleInput) =>
      apiClient.post(`${adminPerson(clanId, menteeId)}/settle`, input),
    waive: (clanId: string, menteeId: string, input: { chargeIds: string[]; reason: string }) =>
      apiClient.post(`${adminPerson(clanId, menteeId)}/waive`, input),
    undo: (clanId: string, menteeId: string, settlementId: string) =>
      apiClient.post(`${adminPerson(clanId, menteeId)}/settlements/${settlementId}/undo`),
  },
  /** Whether the workspace uses it, may, or had it taken away. */
  access: {
    status: () => apiClient.get<Envelope<{ access: AbsenceAccess }>>('/organizations/current/absence-credits').then((r) => r.data.access),
  },
  platform: {
    workspaces: () => apiClient.get<Envelope<{ workspaces: AbsenceWorkspace[] }>>('/platform/absence-credits/workspaces').then((r) => r.data.workspaces),
  },
};
