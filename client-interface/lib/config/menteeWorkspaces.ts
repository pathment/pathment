/** Keep deep links stable while grouping related learner tools. */
export const menteeWorkspaces = [
  {
    label: "My learning",
    tabs: [
      { href: "/mentee/tasks", label: "Tasks" },
      { href: "/mentee/roadmap", label: "Roadmap" },
      { href: "/mentee/library", label: "Library" },
      { href: "/mentee/talks", label: "Talks" },
    ],
  },
  {
    label: "My progress",
    tabs: [
      { href: "/mentee/progress", label: "Overview" },
      { href: "/mentee/daily-log", label: "Daily log" },
      { href: "/mentee/gamification", label: "Points & badges" },
      { href: "/mentee/certificates", label: "Certificates" },
    ],
  },
  {
    label: "My support",
    tabs: [
      { href: "/mentee/meetings", label: "My mentor" },
      // Their clan and the mentor in it are the support they actually have, and
      // asking to change clan is a support request - it belongs beside
      // roadblocks, not buried in Settings where nobody would look for it.
      { href: "/mentee/clan", label: "My clan" },
      { href: "/mentee/blockers", label: "Roadblocks" },
      // Only for a mentee whose clan uses it (MenteeWorkspaceTabs).
      { href: "/mentee/absence-credits", label: "Absence credits" },
    ],
  },
  {
    label: "Community",
    tabs: [
      { href: "/mentee/community", label: "Conversations" },
      { href: "/mentee/announcements", label: "Announcements" },
    ],
  },
];
