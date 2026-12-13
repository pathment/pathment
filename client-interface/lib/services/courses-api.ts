import { apiClient } from './api-client';

/**
 * External courses (Buildment). The browser only ever talks to the Pathment
 * API — provider keys live on the server and are never sent here.
 */

/** Access state, owned by the provider. PENDING_ACCOUNT is a successful enrollment. */
export type CourseLifecycle = 'PENDING_ACCOUNT' | 'PAYMENT_REQUIRED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';

export interface CourseStatus {
  connected: boolean;
  provider: string;
  organizationName: string | null;
  appUrl: string | null;
}

export interface Course {
  /** The provider's id — the only id an enrollment accepts. */
  courseId: string;
  courseSlug: string | null;
  title: string;
  description: string | null;
  /** Integer cents. */
  price: number;
  currency: string;
  pricingType: 'FREE' | 'PAID';
  expiresAt: string | null;
  availableSeats: number | null;
  /** A paid course this workspace has for free. */
  freeForOrganization?: boolean;
  /** Edorax's cover, once its course list sends one; the picker draws one meanwhile. */
  coverUrl?: string | null;
}

export interface CourseEnrollment {
  taskId: string;
  taskStatus: string | null;
  provider: string;
  courseId: string;
  courseTitle: string;
  learnerEmail: string;
  lifecycle: CourseLifecycle;
  progressStatus: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
  overallProgress: number;
  completedLessons: number | null;
  totalLessons: number | null;
  currentChapter: { id?: string; title?: string; progress?: number } | null;
  /** The modules this task covers; null = the whole course. */
  moduleScope?: CourseModuleRef[] | null;
  /** Each covered module's state from the last sync. */
  moduleProgress?: CourseModuleProgress[] | null;
  /** Shown and completable, but not required: it never moves the progress bar. */
  isOptional?: boolean;
  lastSyncedAt: string | null;
  appUrl: string | null;
  /** The course itself on Edorax; falls back to appUrl when its slug is unknown. */
  courseUrl?: string | null;
  /** Set when the latest refresh failed and this is the previous snapshot. */
  syncError: string | null;
}

/** A module by Edorax's stable key. */
export interface CourseModuleRef {
  key: string;
  title: string;
}

export interface CourseModuleProgress extends CourseModuleRef {
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
  progress: number;
  completedChapters: number | null;
  totalChapters: number | null;
  /** When the module was finished on Edorax, if it was. */
  completedAt?: string | null;
  /** Finished before this task was assigned: carried over, not new work. */
  doneBefore?: boolean;
}

/** A course's modules, for assigning part of it. */
export interface CourseOutline {
  courseId: string;
  /** False when Edorax has no keyed module list for the course: it can only be assigned whole. */
  available: boolean;
  /** MODULE: learners can take modules in any order. COURSE: each chapter waits for the one before. */
  lockScope: 'COURSE' | 'MODULE';
  modules: { key: string | null; title: string; order: number; chapterCount: number }[];
}

/** One mentee's answer from "Enroll". `assignmentId` is what the task is then assigned with. */
export interface CourseEnrollResult {
  menteeId: string;
  ok: boolean;
  assignmentId?: string;
  lifecycle?: CourseLifecycle;
  learnerEmail?: string;
  error?: string;
}

export const coursesApi = {
  status: () => apiClient.get('/courses/status'),
  list: (refresh = false) => apiClient.get('/courses', { params: refresh ? { refresh: true } : undefined }),
  /** The course's modules with their stable keys. */
  outline: (courseId: string) => apiClient.get(`/courses/${encodeURIComponent(courseId)}/outline`),
  getForTask: (taskId: string, refresh = false) =>
    apiClient.get(`/courses/assignments/${taskId}`, { params: refresh ? { refresh: true } : undefined }),
  /** What each mentee already has of this course (assigned, started, completed — and where). */
  standing: (courseId: string, menteeIds: string[], clanId?: string | null) =>
    apiClient.post(`/courses/${encodeURIComponent(courseId)}/standing`, { menteeIds, ...(clanId ? { clanId } : {}) }),
  /** Enroll mentees on the provider ahead of assigning the course task. */
  enroll: (courseId: string, menteeIds: string[]) => apiClient.post('/courses/enrollments', { courseId, menteeIds }),
  /** Cancel enrollments that were never assigned as a task. */
  release: (courseId: string, enrollments: { menteeId: string; assignmentId: string }[]) =>
    apiClient.post('/courses/enrollments/release', { courseId, enrollments }),
};

export const formatCoursePrice = (course: Pick<Course, 'price' | 'currency' | 'pricingType'>) =>
  course.pricingType === 'FREE' || !course.price
    ? 'Free'
    : new Intl.NumberFormat(undefined, { style: 'currency', currency: course.currency || 'USD' }).format(course.price / 100);
