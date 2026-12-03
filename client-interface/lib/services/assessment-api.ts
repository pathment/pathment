import { apiClient } from './api-client';

export type AssessmentQuestionType = 'mcq' | 'multi_select' | 'true_false' | 'short_text' | 'long_text' | 'file_upload' | 'external_link' | 'video' | 'audio' | 'code';

export interface AssessmentQuestionInput {
  id?: string;
  type: AssessmentQuestionType;
  prompt: string;
  required?: boolean;
  points?: number;
  options?: { id?: string; label: string }[];
  correctOptionIds?: string[];
  /** Grading guidance the AI scores an open-ended answer against. */
  rubric?: string | null;
  config?: Record<string, unknown>;
}

export interface Assessment {
  id: string;
  title: string;
  description?: string;
  instructions?: string;
  programId?: string | null;
  passingScore?: number | null;
  /** Holistic "what a strong candidate looks like" guidance for the AI's overall score. */
  aiRubric?: string | null;
  timeLimitMins?: number | null;
  /** The time limit is a real deadline from when they start (auto-submits). */
  enforceTimeLimit?: boolean;
  /** Camera on and entire screen shared; snapshots of both. */
  proctored?: boolean;
  status: 'draft' | 'published' | 'archived';
  questionCount?: number;
  totalPoints?: number;
  questions?: (AssessmentQuestionInput & { id: string })[];
  /** A read-only preview link for people outside Pathment is switched on. */
  previewShareEnabled?: boolean;
  /** The secret in that link (kept while switched off, so the same link comes back). */
  previewShareToken?: string | null;
}

/** The outside-Pathment preview link's state, after a change. */
export interface AssessmentPreviewShare { enabled: boolean; token: string | null; workspace: string }

/** A reusable piece of rubric text. */
export interface RubricSnippet { id: string; title: string; body: string }

/** Assessment authoring - admin only. */
export const assessmentApi = {
  list: (params?: { programId?: string; status?: string }) =>
    apiClient.get<any>('/assessments', { params }).then((r) => (r.data?.assessments || []) as Assessment[]),
  get: (id: string) => apiClient.get<any>(`/assessments/${id}`).then((r) => r.data?.assessment as Assessment),
  create: (data: Partial<Assessment>) => apiClient.post<any>('/assessments', data).then((r) => r.data?.assessment as Assessment),
  update: (id: string, data: Partial<Assessment>) => apiClient.patch<any>(`/assessments/${id}`, data).then((r) => r.data?.assessment as Assessment),
  setQuestions: (id: string, questions: AssessmentQuestionInput[]) =>
    apiClient.put<any>(`/assessments/${id}/questions`, { questions }).then((r) => r.data?.assessment as Assessment),
  remove: (id: string) => apiClient.delete<any>(`/assessments/${id}`),
  /** Switch the outside-Pathment preview link on or off, or replace it (`regenerate`). */
  setPreviewShare: (id: string, body: { enabled?: boolean; regenerate?: boolean }) =>
    apiClient.put<any>(`/assessments/${id}/preview-share`, body).then((r) => r.data?.share as AssessmentPreviewShare),

  // ── Reusable rubric snippets ────────────────────────────────────────────
  listSnippets: () =>
    apiClient.get<any>('/assessments/snippets').then((r) => (r.data?.snippets || []) as RubricSnippet[]),
  createSnippet: (data: { title: string; body: string }) =>
    apiClient.post<any>('/assessments/snippets', data).then((r) => r.data?.snippet as RubricSnippet),
  deleteSnippet: (id: string) => apiClient.delete<any>(`/assessments/snippets/${id}`),
};
