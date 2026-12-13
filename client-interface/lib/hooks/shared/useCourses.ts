'use client';

import { qk, STALE, useApiQuery } from '@/lib/query';
import { coursesApi, type Course, type CourseEnrollment, type CourseOutline, type CourseStatus } from '@/lib/services/courses-api';
import type { CourseStanding } from '@/lib/courses/standing';

const DISCONNECTED: CourseStatus = { connected: false, provider: 'buildment', organizationName: null, appUrl: null };

/**
 * Whether this workspace has a working course-provider connection. Every
 * course surface (the Courses tab, the Course task type) hangs off this, so a
 * failed request reads as "not connected" rather than as an error.
 */
export function useCoursesStatus(enabled = true) {
  const { data, loading } = useApiQuery<CourseStatus>({
    queryKey: qk.courses.status,
    queryFn: async () => {
      try {
        const res: any = await coursesApi.status(); // eslint-disable-line @typescript-eslint/no-explicit-any
        return res?.data ?? DISCONNECTED;
      } catch { return DISCONNECTED; }
    },
    enabled,
    staleTime: STALE.long,
  });
  return { status: data ?? DISCONNECTED, connected: data?.connected === true, loading };
}

/** Courses this workspace may assign, read live from the provider. */
export function useCourses(enabled = true) {
  const { data, loading, fetching, error, refetch } = useApiQuery<Course[]>({
    queryKey: qk.courses.list,
    queryFn: async () => {
      const res: any = await coursesApi.list(); // eslint-disable-line @typescript-eslint/no-explicit-any
      return res?.data?.courses ?? [];
    },
    enabled,
    errorMessage: 'Could not load courses',
  });
  return { courses: data ?? [], loading, fetching, error, refetch };
}

/** One course task's enrollment + progress snapshot. */
export function useCourseEnrollment(taskId: string | null | undefined) {
  const { data, loading, fetching, error, refetch } = useApiQuery<CourseEnrollment | null>({
    queryKey: qk.courses.enrollment(taskId || ''),
    queryFn: async () => {
      const res: any = await coursesApi.getForTask(taskId as string); // eslint-disable-line @typescript-eslint/no-explicit-any
      return res?.data?.enrollment ?? null;
    },
    enabled: !!taskId,
    staleTime: STALE.short,
    errorMessage: 'Could not load the course',
  });
  return { enrollment: data ?? null, loading, fetching, error, refetch };
}

/**
 * A course's modules, for assigning part of it. A failed read is "no module
 * list": the course can then still be assigned whole, as it always could.
 */
export function useCourseOutline(courseId: string | null | undefined) {
  const { data, loading } = useApiQuery<CourseOutline | null>({
    queryKey: qk.courses.outline(courseId || ''),
    queryFn: async () => {
      try {
        const res: any = await coursesApi.outline(courseId as string); // eslint-disable-line @typescript-eslint/no-explicit-any
        return res?.data?.outline ?? null;
      } catch { return null; }
    },
    enabled: !!courseId,
    staleTime: STALE.long,
  });
  return { outline: data ?? null, loading };
}

/**
 * What each of these mentees already has of one course — assigned, started,
 * finished, here or elsewhere — so the assign drawer can say so before anyone
 * submits. Keyed by mentee id. A failed check shows nothing rather than
 * blocking: the server still refuses a repeat with COURSE_ALREADY_COMPLETED.
 */
export function useCourseStanding(courseId: string | null | undefined, menteeIds: string[], clanId?: string | null) {
  const ids = [...menteeIds].sort();
  const { data, loading, refetch } = useApiQuery<Record<string, CourseStanding>>({
    queryKey: qk.courses.standing(courseId || '', `${clanId || ''}:${ids.join(',')}`),
    queryFn: async () => {
      try {
        const res: any = await coursesApi.standing(courseId as string, ids, clanId); // eslint-disable-line @typescript-eslint/no-explicit-any
        const rows: CourseStanding[] = res?.data?.results ?? [];
        return Object.fromEntries(rows.map((r) => [r.menteeId, r]));
      } catch { return {}; }
    },
    enabled: !!courseId && ids.length > 0,
    staleTime: STALE.short,
  });
  return { byMentee: data ?? {}, loading, refetch };
}
