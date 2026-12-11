/**
 * Client mirror of the server permission vocabulary
 * (server/src/config/permissions.js). Use these constants with useCan() /
 * <PermissionGuard> to show or hide UI. NOTE: this is UX only - the server is
 * always the source of truth and re-checks every request.
 */
export const PERMISSIONS = {
  PROGRAM_CREATE: 'program.create',
  PROGRAM_MANAGE: 'program.manage',
  PROGRAM_PUBLISH: 'program.publish',
  COHORT_MANAGE: 'cohort.manage',
  ROADMAP_AUTHOR: 'roadmap.author',
  ROADMAP_PUBLISH_LOCAL: 'roadmap.publish_local',
  INTAKE_MANAGE: 'intake.manage',
  ASSESSMENT_AUTHOR: 'assessment.author',
  INVITE_CREATE: 'invite.create',
  CLAN_CREATE: 'clan.create',
  CLAN_MANAGE_MEMBERS: 'clan.manage_members',
  /** Upload / change the clan photo. Co-mentors have it by default; lead can revoke. */
  CLAN_AVATAR: 'clan.avatar',
  MENTEE_VIEW: 'mentee.view',
  MENTEE_MANAGE: 'mentee.manage',
  MENTEE_ADD: 'mentee.add',
  MENTEE_TRANSFER: 'mentee.transfer',
  /** Move a whole clan's mentees, with their work, into another clan (handover pool). */
  CLAN_MERGE: 'clan.merge',
  USER_MANAGE: 'user.manage',
  TASK_ASSIGN: 'task.assign',
  TASK_REVIEW: 'task.review',

  /** System Pool (pre-clan selection), each checked at the pool's programme. */
  POOL_MANAGE: 'pool.manage',
  POOL_MEMBERS: 'pool.members',
  POOL_ASSIGN: 'pool.assign',
  POOL_REVIEW: 'pool.review',
  POOL_SELECT: 'pool.select',

  /** Arrange your own day. A mentee holds this at self scope. */
  SCHEDULE_PLAN: 'schedule.plan',
  /** Shape somebody else's day: assign a template, lock a block, push to all. */
  SCHEDULE_ASSIGN: 'schedule.assign',
  /** Sign off the grade a mentee's certificate is issued at. */
  CERTIFICATE_VERIFY: 'certificate.verify',
  LIBRARY_MANAGE: 'library.manage',
  COMMUNITY_POST: 'community.post',
  COMMUNITY_MODERATE: 'community.moderate',
  ANNOUNCEMENT_POST: 'announcement.post',
  GAMIFICATION_MANAGE: 'gamification.manage',
  ANALYTICS_VIEW: 'analytics.view',
  ACCESS_MANAGE: 'access.manage',
  SYSTEM_SETTINGS: 'system.settings',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * The permissions a co-mentor holds BY DEFAULT (full mentoring parity with a
 * lead mentor, minus team management). This is exactly the set a lead mentor or
 * admin can toggle on/off for an individual co-mentor on the clan-team screen.
 * Keep in sync with the server's co_mentor role bundle (server/src/config/roles.js).
 */
export const CO_MENTOR_PERMISSIONS: { key: Permission; label: string; description: string }[] = [
  { key: PERMISSIONS.MENTEE_VIEW, label: 'View mentees', description: 'See mentee profiles, progress, and submissions.' },
  { key: PERMISSIONS.MENTEE_MANAGE, label: 'Manage mentees', description: 'Add notes, manage placement, and act on insights.' },
  { key: PERMISSIONS.MENTEE_ADD, label: 'Add mentees', description: 'Bring new mentees into the clan or invite them by email.' },
  { key: PERMISSIONS.MENTEE_TRANSFER, label: 'Move mentees between clans', description: 'Ask another clan to take a mentee, and accept mentees moving into this clan.' },
  { key: PERMISSIONS.TASK_ASSIGN, label: 'Assign tasks', description: 'Create and assign tasks to mentees.' },
  { key: PERMISSIONS.TASK_REVIEW, label: 'Review work', description: 'Mark tasks complete and leave feedback.' },
  { key: PERMISSIONS.SCHEDULE_PLAN, label: 'Plan a day', description: 'Put work into a mentee\'s time blocks, move it, and tick it off with them.' },
  { key: PERMISSIONS.SCHEDULE_ASSIGN, label: 'Assign schedules', description: 'Give a mentee a day-shape, lock a block, and push one block to the whole clan.' },
  { key: PERMISSIONS.CERTIFICATE_VERIFY, label: 'Verify certificates', description: 'Confirm or change the grade a mentee\'s certificate is issued at.' },
  { key: PERMISSIONS.CLAN_AVATAR, label: 'Change clan photo', description: 'Upload or replace the clan photo. On by default; the lead can turn this off.' },
  { key: PERMISSIONS.ROADMAP_PUBLISH_LOCAL, label: 'Publish roadmaps', description: "Build and publish the clan's roadmap." },
  { key: PERMISSIONS.LIBRARY_MANAGE, label: 'Manage library', description: 'Add and edit shared resources.' },
  { key: PERMISSIONS.ANNOUNCEMENT_POST, label: 'Post announcements', description: 'Broadcast updates to the clan.' },
  { key: PERMISSIONS.ANALYTICS_VIEW, label: 'View analytics', description: 'See clan health and insights.' },
  { key: PERMISSIONS.COMMUNITY_POST, label: 'Post in community', description: 'Take part in community spaces.' },
];
