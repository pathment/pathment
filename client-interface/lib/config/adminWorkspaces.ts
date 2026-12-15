export interface AdminWorkspaceTab {
  href: string;
  label: string;
  permission?: string;
  /** Shown when the user holds ANY of these (e.g. every pool.* permission). */
  anyOf?: string[];
  /** A paid extra the workspace must have for this tab to be shown. */
  feature?: string;
}

/** Any one of these opens Selection pools — operators and reviewers alike. */
export const POOL_PERMISSION_KEYS = ["pool.manage", "pool.members", "pool.assign", "pool.review", "pool.select"];

export const adminWorkspaces: { label: string; tabs: AdminWorkspaceTab[] }[] = [
  {
    label: "Admissions",
    tabs: [
      {
        href: "/admin/cohorts",
        label: "Intake",
        permission: "intake.manage",
      },
      {
        href: "/admin/pools",
        label: "Selection pools",
        anyOf: POOL_PERMISSION_KEYS,
      },
      {
        href: "/admin/assessments",
        label: "Assessments",
        permission: "assessment.author",
      },
      {
        href: "/admin/invites",
        label: "Invites",
        permission: "invite.create",
      },
    ],
  },
  {
    label: "People",
    tabs: [
      {
        href: "/admin/clans",
        label: "Clans",
        permission: "clan.create",
      },
      {
        href: "/admin/users/mentors",
        label: "Mentors",
        permission: "user.manage",
      },
      {
        href: "/admin/users/mentees",
        label: "Mentees",
        permission: "user.manage",
      },
      {
        href: "/admin/enrollment/overview",
        label: "Enrollments",
        permission: "mentee.manage",
      },
      {
        href: "/admin/requests",
        label: "Clan requests",
        permission: "mentee.manage",
      },
      {
        href: "/admin/pool",
        label: "Handover pool",
        // A clan mover reaches this screen and nothing else in the admin area.
        anyOf: ["mentee.transfer", "clan.merge"],
      },
    ],
  },
  {
    label: "Learning",
    tabs: [
      {
        href: "/admin/programs/list",
        label: "Programs",
        permission: "program.manage",
      },
      {
        href: "/admin/roadmaps",
        label: "Roadmaps",
        permission: "roadmap.author",
      },
      {
        href: "/admin/schedules",
        label: "Schedules",
        permission: "program.manage",
      },
      {
        href: "/admin/library",
        label: "Library",
      },
      {
        href: "/admin/talks",
        label: "Talks",
      },
      {
        href: "/admin/mentor-spec",
        label: "Handbook",
      },
    ],
  },
  {
    label: "Recognition",
    tabs: [
      {
        href: "/admin/certificates",
        label: "Certificates",
        permission: "program.manage",
      },
      {
        href: "/admin/promotions",
        label: "Co-mentor nominations",
        // Run per programme: a program_admin manages these for the programmes
        // they hold; the server narrows every read and write to them.
        permission: "mentee.manage",
      },
      {
        href: "/admin/top-performers",
        label: "Top performers",
        // Run per programme: a program_admin manages these for the programmes
        // they hold; the server narrows every read and write to them.
        permission: "mentee.manage",
      },
      {
        href: "/admin/rewards",
        label: "Rewards",
        permission: "gamification.manage",
      },
    ],
  },
  {
    label: "Community",
    tabs: [
      {
        href: "/admin/community",
        label: "Conversations",
        permission: "community.moderate",
      },
      {
        href: "/admin/announcements",
        label: "Announcements",
        permission: "community.moderate",
      },
      {
        href: "/admin/meetings",
        label: "Live meetings",
        permission: "analytics.view",
      },
      {
        href: "/admin/moderation",
        label: "Moderation",
        permission: "community.moderate",
      },
      {
        href: "/admin/feedback",
        label: "Feedback",
        permission: "feedback.manage",
      },
    ],
  },
  {
    label: "Insights",
    tabs: [
      {
        // Gated on mentee.view rather than analytics.view: this shows one
        // person's work by name, which is a different thing from seeing the
        // numbers in aggregate.
        href: "/admin/reports",
        label: "Reports",
        permission: "mentee.view",
      },
      {
        href: "/admin/insights",
        label: "Overview",
        permission: "analytics.view",
      },
      {
        href: "/admin/activity",
        label: "Activity",
        permission: "analytics.view",
      },
      {
        href: "/admin/follow-ups",
        label: "Follow-ups",
        permission: "analytics.view",
      },
      {
        // A paid extra: the tab is only there for a workspace that has it.
        href: "/admin/absence-credits",
        label: "Absence credits",
        permission: "analytics.view",
        feature: "absenceCredits",
      },
    ],
  },
  {
    label: "Administration",
    tabs: [
      {
        href: "/admin/access",
        label: "Roles & access",
        permission: "access.manage",
      },
      {
        href: "/admin/emails",
        label: "Email queue",
        permission: "system.settings",
      },
    ],
  },
];
export function matchesAdminTab(pathname: string, href: string) {
  if (
    href === "/admin/programs/list" &&
    pathname.startsWith("/admin/programs/")
  )
    return true;
  if (href === "/admin/users/mentors" && pathname.startsWith("/admin/mentors/"))
    return true;
  if (href === "/admin/users/mentees" && pathname.startsWith("/admin/mentees/"))
    return true;
  return pathname === href || pathname.startsWith(`${href}/`);
}
