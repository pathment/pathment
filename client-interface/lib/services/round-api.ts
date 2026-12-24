import { apiClient } from './api-client';
import type {
  Blocker, PlacementPreview, RoadmapOption, ScoreColumn, ScoreRow, ScoringPolicy, Shortlist, BatchResult,
} from './pool-api';
import type { ClanCardData } from '@/lib/clans/suggest';

/**
 * A selection round that is a clan (`Clan.kind = 'pool'`).
 *
 * The round itself lives under `/api/clans/:id/selection/*`, because a round
 * IS a clan: its roster, its work, its review and its chat are the clan's own
 * endpoints and are not repeated here. Only what is particular to selecting
 * people — the terms, the work set per level, the ranking, the shortlist and
 * placement — has its own calls.
 *
 * Everything from `scores` down answers in exactly the shapes `poolApi` does,
 * which is what lets one Selection screen serve both kinds of round while the
 * live ones move across. `SelectionApi` is that shared contract.
 */

export interface RoundSummary {
  id: string;
  name: string;
  description: string | null;
  avatarUrl: string | null;
  status: 'active' | 'inactive' | 'archived';
  frozenAt: string | null;
  programId: string;
  program: { id: string; name: string } | null;
  /** The intake that feeds it, if one does. */
  cohort: { id: string; name: string } | null;
  quota: number;
  qualificationDueAt: string | null;
  /** How many levels have work set for them. */
  levelRules: number;
  memberCount: number;
  selectedCount: number;
  createdAt: string;
}

export interface RoundSettings {
  quota: number;
  waitlistSize: number;
  qualificationDueAt: string | null;
  scoringPolicy: { difficultyPoints: Record<string, number> };
  targetClanIds?: string[];
  /** Who is ready to be selected: at least this % of the points, and of their work approved. 0 = no bar. */
  criteria?: { minScorePct: number; minDonePct: number };
}

/** What one level is set to do: a roadmap, optionally only some of its steps. */
export interface LevelRule {
  level: string;
  roadmapId: string;
  stepIndexes: number[] | null;
  /** The round's own roadmap for this level (work written here), not one it picked steps from. */
  own?: boolean;
}

/** Why a candidate has been given nothing. `null` when they have work. */
/**
 * Why a candidate has nothing. `no_work_set` is the round's own fault rather
 * than theirs, and it is the one an admin can fix in ten seconds — which is
 * why the row says it instead of going blank.
 */
export type NoWorkReason = 'no_work_set' | 'no_level' | 'no_rule_for_level' | null;

export interface RoundCandidate {
  memberId: string;
  userId: string | null;
  name: string;
  email: string;
  /** Their profile photo. Null while they are only invited and have no account. */
  avatarUrl?: string | null;
  level: string | null;
  joinedAt: string;
  decision: 'selected' | 'waitlisted' | 'not_selected' | 'withdrawn' | 'disqualified' | null;
  decisionReason: string | null;
  totalScore: number | null;
  rank: number | null;
  placementStatus: 'pending' | 'placed' | 'failed' | null;
  placementError: string | null;
  placedClan: { id: string; name: string } | null;
  work: { assigned: number; awaitingReview: number; scored: number };
  noWorkReason: NoWorkReason;
}

/**
 * One piece of work waiting for a review in this round.
 *
 * It IS a mentor `ApprovalItem` — the server builds both through one row
 * builder — plus the two things only a round knows: the level the candidate
 * is doing it at, and what the work is worth on this round's own curve rather
 * than the programme's standard points.
 */
export interface RoundReviewItem {
  submissionId: string;
  taskId: string;
  /** The round itself, since a round IS the clan the work was assigned in. */
  clan: { id: string; name: string } | null;
  roadmapTaskId: string | null;
  version: number;
  submissionText: string;
  submissionUrls: string[];
  files: { id: string | number; fileName: string; fileUrl: string; fileType?: string | null }[];
  submittedAt: string;
  isLate: boolean;
  title: string;
  type: string | null;
  brief: string | null;
  deliverable: string | null;
  criteria: string[];
  maxPoints: number;
  dueDate: string | null;
  menteeTimezone: string | null;
  isExtensionRequest: boolean;
  extensionReason: string | null;
  extensionDays: number | null;
  level?: string | null;
  mentee: { id: string; name: string; avatar: string; profilePictureUrl: string | null } | null;
}

/** One piece of a round's own work, as the level screen lists it. */
export interface RoundWorkStep {
  id: string;
  title: string;
  type: string;
  difficulty: string;
  dueOffsetDays: number | null;
  taskOrder: number;
}

export interface DeletionPreview {
  kind: string;
  id: string;
  name: string;
  counts: Record<string, number>;
  detaches?: Record<string, { id: string; name: string }> | null;
  blockers: { key: string; count: number; text: string }[];
}

export interface RoundMentor {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: 'lead_mentor' | 'co_mentor' | 'core_team';
  status: string;
}

export interface RoundDetail {
  round: {
    id: string;
    name: string;
    description: string | null;
    avatarUrl: string | null;
    status: 'active' | 'inactive' | 'archived';
    frozenAt: string | null;
    programId: string;
    cohort: { id: string; name: string; levels: { key: string; label: string }[] } | null;
    settings: RoundSettings;
    levelRules: LevelRule[];
    /** Who reviews this round. The round IS a clan, so these are its mentors. */
    mentors: RoundMentor[];
  };
  candidates: RoundCandidate[];
  /** The levels this round aims work at. */
  levels: string[];
  awaitingReview: number;
  /** Requests for more time nobody has answered yet. */
  extensions: RoundExtension[];
  /** Accepted through the intake, invited, and not signed up yet. */
  awaitingSignUp?: RoundSignUpSummary;
}

/** Where one waiting person's invitation stands. */
export type InvitationState = 'pending' | 'expiring_soon' | 'expired' | 'revoked' | 'not_sent' | 'used';

export interface RoundSignUpSummary {
  total: number;
  pending: number;
  expiringSoon: number;
  /** Expired, pulled or never sent: these need the invitation sent again. */
  needsResend: number;
  nextExpiry: string | null;
}

/** Somebody accepted into this round's intake who has no account yet. */
export interface RoundAwaitingPerson {
  applicationId: string;
  firstName: string;
  lastName: string;
  email: string;
  level: string | null;
  acceptedAt: string | null;
  invitation: { state: InvitationState; sentAt: string | null; expiresAt: string | null; daysLeft: number | null };
}

export interface RoundResendResult {
  sent: number;
  skipped: { applicationId: string; reason: string }[];
  failed: { applicationId: string; reason: string }[];
}

/** One piece of a candidate's work in the round. */
export interface RoundWork {
  id: string;
  title: string;
  kind: string;
  difficulty: string | null;
  points: number | null;
  status: string;
  dueDate: string | null;
}

/** A request for more time, as the round's screens read it. */
export interface RoundExtension {
  id: string;
  taskId: string;
  taskTitle?: string;
  dueDate?: string | null;
  days: number | null;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | null;
  askedAt: string | null;
  candidate?: { id: string | null; name: string; email: string };
}

/** Where a round can send people: programmes the caller may place into, and one programme's clans. */
export interface RoundDestinations {
  /** The programme `clans` belongs to. */
  programId: string;
  ownProgramId: string;
  programs: { id: string; name: string; clanCount: number }[];
  clans: ClanCardData[];
  /** The clans already chosen for this round, whichever programme they are in. */
  chosen: ClanCardData[];
}

/** The round's work, flattened across its levels — one entry per step. */
export interface RoundWorkItem {
  id: string;
  roadmapTaskId: string;
  title: string;
  kind: string;
  points: number;
  required: boolean;
  levels: string[];
}

/**
 * What the Selection screen needs of a round, whichever kind it is.
 * `poolApi` satisfies this for a `CandidatePool`; `roundApi` for a clan round.
 */
export interface SelectionApi {
  scores: (id: string) => Promise<{
    rows: ScoreRow[]; blockers: Blocker[]; warnings: Blocker[];
    possible: number; work: ScoreColumn[]; policy: ScoringPolicy;
  }>;
  shortlists: (id: string) => Promise<Shortlist[]>;
  shortlist: (id: string, shortlistId: string) => Promise<Shortlist>;
  generateShortlist: (id: string) => Promise<{ shortlist: Shortlist; reused: boolean }>;
  confirm: (id: string, shortlistId: string, overrides: { memberId: string; outcome: string; reason: string }[]) => Promise<Shortlist>;
  placementPreview: (id: string) => Promise<PlacementPreview>;
  setTargets: (id: string, targets: { memberId: string; clanId: string | null }[]) => Promise<unknown>;
  place: (id: string, memberIds?: string[]) => Promise<BatchResult>;
}

type Envelope<T> = { data: T };
const at = (id: string) => `/clans/${id}/selection`;

export const roundApi = {
  list: (params?: { programId?: string }) =>
    apiClient.get<Envelope<{ rounds: RoundSummary[] }>>('/pools/rounds', { params }).then((r) => r.data.rounds ?? []),
  create: (body: { programId: string; name: string; description?: string; leadMentorId?: string | null; cohortId?: string | null }) =>
    apiClient.post<Envelope<{ round: { id: string; name: string } }>>('/pools/rounds', body).then((r) => r.data.round),

  get: (id: string) => apiClient.get<Envelope<RoundDetail>>(at(id)).then((r) => r.data),
  roster: (id: string) =>
    apiClient.get<Envelope<{ candidates: RoundCandidate[]; levels: string[]; awaitingReview: number }>>(`${at(id)}/members`).then((r) => r.data),

  /** Accepted through the intake and not signed up yet, most urgent first. */
  awaitingSignUp: (id: string) =>
    apiClient.get<Envelope<{ intake: { id: string; name: string } | null; summary: RoundSignUpSummary; people: RoundAwaitingPerson[] }>>(
      `${at(id)}/awaiting-sign-up`,
    ).then((r) => r.data),
  /** Send the invitation again: to these applications, or to everyone still waiting. */
  resendSignUp: (id: string, applicationIds?: string[]) =>
    apiClient.post<Envelope<RoundResendResult>>(
      `${at(id)}/awaiting-sign-up/resend`, applicationIds?.length ? { applicationIds } : {},
    ).then((r) => r.data),

  /** Point an intake at this round, or pass null to take it off the one it is on. */
  attachIntake: (id: string, cohortId: string | null) =>
    apiClient.put<Envelope<{ attached: { id: string; name: string } | null; placed?: number }>>(`${at(id)}/intake`, { cohortId }).then((r) => r.data),

  settings: (id: string) =>
    apiClient.get<Envelope<{ settings: RoundSettings; levelRules: LevelRule[]; work: RoundWorkItem[] }>>(`${at(id)}/settings`).then((r) => r.data),
  setSettings: (id: string, body: Partial<RoundSettings>) =>
    apiClient.put<Envelope<{ settings: RoundSettings }>>(`${at(id)}/settings`, body).then((r) => r.data.settings),
  /** Replace what every level is set to do. A level with no rule gets no work. */
  setLevelRules: (id: string, rules: { level: string; roadmapId: string; stepIndexes?: number[] | null }[]) =>
    apiClient.put<Envelope<{ levelRules: LevelRule[] }>>(`${at(id)}/level-rules`, { rules }).then((r) => r.data.levelRules),
  setMemberLevel: (id: string, userId: string, level: string | null) =>
    apiClient.put<Envelope<{ level: string | null; assigned: number; reason: string | null }>>(
      `${at(id)}/members/${userId}/level`, { level },
    ).then((r) => r.data),

  // ── One candidate: their work, and the time they ask for ───────────────────
  candidateWork: (id: string, userId: string) =>
    apiClient.get<Envelope<{ work: RoundWork[]; extensions: RoundExtension[] }>>(`${at(id)}/members/${userId}/work`).then((r) => r.data),
  /** Give one candidate a roadmap's work on top of whatever their level gave them. */
  giveWork: (id: string, userId: string, body: { roadmapId: string; stepIndexes?: number[] | null }) =>
    apiClient.post<Envelope<{ assigned: number; reason?: string }>>(`${at(id)}/members/${userId}/work`, body).then((r) => r.data),
  takeWorkBack: (id: string, taskId: string) => apiClient.delete(`${at(id)}/work/${taskId}`),
  openExtensions: (id: string) =>
    apiClient.get<Envelope<{ extensions: RoundExtension[] }>>(`${at(id)}/extensions`).then((r) => r.data.extensions ?? []),
  answerExtension: (id: string, submissionId: string, approved: boolean, newDueDate?: string | null) =>
    apiClient.post(`${at(id)}/extensions/${submissionId}`, { approved, newDueDate: newDueDate || null }),

  // ── The shared selection contract ──────────────────────────────────────────
  /**
   * Add one piece of work to a level, and give it to everybody there now.
   *
   * The round owns a roadmap per level and appends to it, so nobody has to go
   * and author one elsewhere before their round can do anything at all.
   */
  addWork: (id: string, body: {
    level: string; title: string; description?: string;
    type?: string; difficulty?: string; dueOffsetDays?: number | null; deliverable?: string;
    acceptanceCriteria?: string[]; openSourceOrgIds?: string[]; talkIds?: string[];
    /** For a course: the Edorax course everyone at the level is enrolled on. */
    courseId?: string;
  }) => apiClient.post<Envelope<{ step: RoundWorkStep; roadmapId: string; given: number }>>(
    `${at(id)}/work`, body,
  ).then((r) => r.data),

  /**
   * Give work to a lot of candidates at once: everybody, one level, or a
   * hand-picked few. Either an existing roadmap (optionally some of its
   * steps) or a piece of work typed on the spot.
   *
   * Not the same as `addWork`, which sets what a LEVEL does and keeps
   * applying to whoever joins later. This is a handout to the people
   * standing here now.
   */
  assignWork: (id: string, body: {
    who?: 'everyone' | 'level' | 'picked';
    level?: string | null;
    userIds?: string[];
    roadmapId?: string | null;
    stepIndexes?: number[] | null;
    custom?: { title: string; description?: string; difficulty?: string; dueOffsetDays?: number | null };
  }) => apiClient.post<Envelope<{ assigned: number; alreadyHad: number; failed: unknown[]; targets: number }>>(
    `${at(id)}/work/assign`, body,
  ).then((r) => r.data),

  /** Take a piece away: cancelled for anybody still carrying it, kept for anybody who handed it in. */
  /** Steps of an existing roadmap, set for a level and given to everybody at it now and later. */
  addLevelSteps: (id: string, body: { level: string; roadmapId: string; stepIndexes: number[] }) =>
    apiClient.post<Envelope<{ roadmapId: string; stepIndexes: number[]; given: number }>>(`${at(id)}/work/steps`, body)
      .then((r) => r.data),
  /** Take a step off a level (or every level, without one). */
  removeWork: (id: string, stepId: string, level?: string) =>
    apiClient.delete<Envelope<{ removed: boolean; cancelled: number }>>(`${at(id)}/work/step/${stepId}`, { params: level ? { level } : undefined })
      .then((r) => r.data),

  /**
   * What is waiting for a review in this round, oldest first.
   *
   * Answers in the mentor approvals shape, so the round opens the same review
   * screen a clan does. Deciding goes through the ordinary
   * `/submissions/:id/review`, which an admin and the round's mentors are both
   * authorised for, rather than a second reviewing path of its own.
   */
  reviewQueue: (id: string) =>
    apiClient.get<Envelope<{ queue: RoundReviewItem[] }>>(`${at(id)}/review-queue`).then((r) => r.data.queue ?? []),

  /** What deleting this round would take with it. Read-only. */
  deletionPreview: (id: string) =>
    apiClient.get<Envelope<DeletionPreview>>(`${at(id)}/deletion-preview`).then((r) => r.data),
  /** Delete it. `force` goes past the "this is not test data" refusal. */
  remove: (id: string, force = false) =>
    apiClient.delete(`${at(id)}`, { params: force ? { force: 'true' } : {} }),

  /**
   * Give every open deadline in the round (or one level's) more days.
   *
   * Round-only on purpose: an old pool's work carries one fixed date for
   * everybody, so there is nothing per-person to shift.
   */
  extendEveryone: (id: string, body: { days: number; level?: string | null }) =>
    apiClient.post<Envelope<{ moved: number; days: number }>>(`${at(id)}/extend-all`, body).then((r) => r.data),

  scores: (id: string) =>
    apiClient.get<Envelope<{
      rows: ScoreRow[]; blockers: Blocker[]; warnings: Blocker[];
      possible: number; work: ScoreColumn[]; policy: ScoringPolicy;
    }>>(`${at(id)}/scores`).then((r) => r.data),
  shortlists: (id: string) =>
    apiClient.get<Envelope<{ shortlists: Shortlist[] }>>(`${at(id)}/shortlists`).then((r) => r.data.shortlists ?? []),
  shortlist: (id: string, shortlistId: string) =>
    apiClient.get<Envelope<{ shortlist: Shortlist }>>(`${at(id)}/shortlists/${shortlistId}`).then((r) => r.data.shortlist),
  generateShortlist: (id: string) =>
    apiClient.post<Envelope<{ shortlist: Shortlist; reused: boolean }>>(`${at(id)}/shortlists`, {}).then((r) => r.data),
  confirm: (id: string, shortlistId: string, overrides: { memberId: string; outcome: string; reason: string }[]) =>
    apiClient.post<Envelope<{ shortlist: Shortlist }>>(`${at(id)}/shortlists/${shortlistId}/confirm`, { overrides }).then((r) => r.data.shortlist),
  setDecision: (id: string, memberId: string, decision: string, reason: string) =>
    apiClient.post(`${at(id)}/members/${memberId}/decision`, { decision, reason }),

  /** Decide for several candidates at once; `null` makes them undecided again. */
  decide: (id: string, memberIds: string[], decision: 'selected' | 'waitlisted' | 'not_selected' | null) =>
    apiClient.post<Envelope<{ changed: number; skipped: number }>>(`${at(id)}/decide`, { memberIds, decision }).then((r) => r.data),
  /** Move candidates into a real clan, in any programme (selecting them on the way). */
  moveToClan: (id: string, memberIds: string[], clanId: string) =>
    apiClient.post<Envelope<BatchResult>>(`${at(id)}/move`, { memberIds, clanId }).then((r) => r.data),

  placementPreview: (id: string) => apiClient.get<Envelope<PlacementPreview>>(`${at(id)}/placement/preview`).then((r) => r.data),
  /** A suggested clan for each of these candidates, selected yet or not. */
  placementPreviewFor: (id: string, memberIds: string[], programId?: string | null) =>
    apiClient.post<Envelope<PlacementPreview>>(`${at(id)}/placement/preview`, { memberIds, programId: programId || null }).then((r) => r.data),
  /** The programmes and clans this round can place into. */
  destinations: (id: string, programId?: string | null) =>
    apiClient.get<Envelope<RoundDestinations>>(`${at(id)}/destinations`, { params: programId ? { programId } : undefined }).then((r) => r.data),
  setTargets: (id: string, targets: { memberId: string; clanId: string | null }[]) =>
    apiClient.put(`${at(id)}/placement/targets`, { targets }),
  place: (id: string, memberIds?: string[]) =>
    apiClient.post<Envelope<BatchResult>>(`${at(id)}/placement/run`, memberIds ? { memberIds } : {}).then((r) => r.data),
};

export type { RoadmapOption };
