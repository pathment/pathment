const NOTIFICATION_EVENTS = {
  TASK_SUBMITTED: 'task_submitted',
  SUBMISSION_REVIEWED: 'submission_reviewed',
  FEEDBACK_SENT: 'feedback_sent',
  TASK_ASSIGNED: 'task_assigned',
  ROADMAP_ADVANCED: 'roadmap_advanced',
  TASK_DEADLINE_APPROACHING: 'task_deadline_approaching',
  CHAT_MESSAGE_NEW: 'chat_message_new',
  MENTEE_ENROLLED: 'mentee_enrolled',
  MENTOR_ASSIGNED: 'mentor_assigned',
  PROGRAM_UPDATED: 'program_updated',
  SUBMISSION_DEADLINE_PASSED: 'submission_deadline_passed',
  ACCOUNT_CREATED_WELCOME: 'account_created_welcome',
  PASSWORD_RESET: 'password_reset',
  WEEKLY_PROGRESS_REPORT: 'weekly_progress_report',
  EXTENSION_REQUESTED: 'extension_requested',
EXTENSION_HANDLED: 'extension_handled',
  DELAY_REJECTED: 'delay_rejected',
  MENTOR_NUDGE: 'mentor_nudge',
  COMMUNITY_MENTION: 'community_mention',
  COMMUNITY_REPLY: 'community_reply',
  COMMUNITY_KUDOS: 'community_kudos',
  COMMUNITY_ANSWER_ACCEPTED: 'community_answer_accepted',
  COMPLETION_READY_FOR_SIGNOFF: 'completion_ready_for_signoff',
  PROGRAM_COMPLETED: 'program_completed',
  MENTOR_FEEDBACK_REQUESTED: 'mentor_feedback_requested',
  MEETING_CANCELLED: 'meeting_cancelled',
  MEETING_BOOKED: 'meeting_booked',
  MEETING_REMINDER: 'meeting_reminder',
  CROSS_CLAN_ASSIGNED: 'cross_clan_assigned',
  NEW_MENTEE_IN_CLAN: 'new_mentee_in_clan',
  CLAN_GROUP_CHAT: 'clan_group_chat',
  CLAN_MOVED: 'clan_moved',
  CLAN_JOIN_REQUEST_RECEIVED: 'clan_join_request_received',
  CLAN_JOIN_REQUEST_DECIDED: 'clan_join_request_decided',
  STANDING_CLAN_REQUEST_CREATED: 'standing_clan_request_created',
  STANDING_CLAN_REQUEST_DECIDED: 'standing_clan_request_decided',
  MENTEE_TRANSFER_REQUESTED: 'mentee_transfer_requested',
  MENTEE_TRANSFER_DECIDED: 'mentee_transfer_decided',
  CLAN_CHANGE_REQUESTED: 'clan_change_requested',
  CLAN_CHANGE_DECIDED: 'clan_change_decided',
  PROMOTION_NOMINATED: 'promotion_nominated',
  // A mentor put somebody forward as a top performer; the admin decides.
  TOP_PERFORMER_NOMINATED: 'top_performer_nominated',
  // The admin decided — the nominating mentor, and a winner, both hear.
  TOP_PERFORMER_DECIDED: 'top_performer_decided',
  REVIEW_UNLOCK_REQUESTED: 'review_unlock_requested',
  REVIEW_UNLOCK_HANDLED: 'review_unlock_handled',
  MENTEE_PAUSE_SUGGESTED: 'mentee_pause_suggested',
  MENTEE_PAUSED: 'mentee_paused',
  MENTEE_REENGAGE: 'mentee_reengage',
  MENTEE_RETURNED: 'mentee_returned',
  // A mentee was offered to the handover pool; the programme's other mentors
  // are the people who can give them a clan.
  HANDOVER_POOL_PUSHED: 'handover_pool_pushed',
  // Somebody took them. The mentee hears, and so does whoever pushed them.
  HANDOVER_POOL_CLAIMED: 'handover_pool_claimed',
  FEEDBACK_SUBMITTED: 'feedback_submitted',
  FEEDBACK_STATUS_UPDATED: 'feedback_status_updated',
  // Admissions intake (admin-facing)
  APPLICATION_RECEIVED: 'application_received',
  APPLICATION_CAPACITY_REACHED: 'application_capacity_reached',
  // Recurring cohort reviews + admin-hosted meetings (in-app; the rich email +
  // calendar .ics is enqueued separately by the scheduling services)
  REVIEW_SCHEDULED: 'review_scheduled',
  REVIEW_REMINDER: 'review_reminder',
  ABSENCE_CREDITS_UPDATE: 'absence_credits_update',
  ABSENCE_PAYMENT_SENT: 'absence_payment_sent',
  ABSENCE_LEAVE_REQUESTED: 'absence_leave_requested',
  ABSENCE_LEAVE_DECIDED: 'absence_leave_decided',
  ABSENCE_CREDITS_ACCESS: 'absence_credits_access',
  ADMIN_MEETING_INVITE: 'admin_meeting_invite',
  ADMIN_MEETING_REMINDER: 'admin_meeting_reminder',
  // Group discussion meetings: scheduled (in-app; the email + .ics is sent by
  // discussionMeetingService), and the 10 minute reminder / went-live nudge.
  DISCUSSION_MEETING_SCHEDULED: 'discussion_meeting_scheduled',
  DISCUSSION_MEETING_REMINDER: 'discussion_meeting_reminder',
  CERTIFICATE_AWARDED: 'certificate_awarded',
  // Certificates are graded by AI and then signed off by the mentor who
  // actually knows the person. These two carry that round.
  CERTIFICATE_VERIFICATION_REQUESTED: 'certificate_verification_requested',
  CERTIFICATE_VERIFICATION_COMPLETED: 'certificate_verification_completed',
  // The admin has released a clan: its mentors may now send.
  CERTIFICATE_CLAN_APPROVED: 'certificate_clan_approved',
  // System Pool (pre-clan selection). Candidate-facing events are audience
  // 'any': a candidate is in no portal of the three, and their bell must show
  // them. Operator/reviewer events land in the admin area (Selection pools).
  POOL_WORK_ASSIGNED: 'pool_work_assigned',
  POOL_REMINDER: 'pool_reminder',
  POOL_WORK_SUBMITTED: 'pool_work_submitted',
  POOL_WORK_REVIEWED: 'pool_work_reviewed',
  POOL_ATTENTION: 'pool_attention',
  POOL_OUTCOME: 'pool_outcome',
  // Mentor: candidates were selected and are headed for your clan.
  POOL_INCOMING_MENTEES: 'pool_incoming_mentees',
  // A selection round's mentors and admins: a candidate finished a course on
  // Edorax. Nobody hands it in, so without this nobody hears.
  ROUND_COURSE_COMPLETED: 'round_course_completed',
  // Workspace admins: a connected app stopped accepting its saved keys.
  APP_KEYS_REJECTED: 'app_keys_rejected'
};

// Which role's "hat" a notification concerns, so the bell + list can scope to the
// portal the viewer is currently in (a dual-role mentor/mentee sees only the
// active role's items; single-role users are unaffected). 'any' = always shown
// regardless of role (system/security/cross-cutting — never hidden).
//
// This is the DECLARED audience per event and the enforcement point (every event
// must set one — see the matrix-completeness test). At dispatch time the concrete
// per-notification actionUrl wins when it names a role (see resolveAudience),
// because a single event can legitimately fan out to different roles; `audience`
// is the fallback for role-neutral or url-less notifications.
const NOTIFICATION_AUDIENCES = ['mentor', 'mentee', 'admin', 'any'];

const NOTIFICATION_MATRIX = {
  // New applicant landed — in-app only (can be frequent; no email spam).
  [NOTIFICATION_EVENTS.APPLICATION_RECEIVED]: {
    type: 'intake',
    audience: 'admin',
    preferenceKey: 'application_received',
    channels: { inApp: true, email: false, chat: false }
  },
  // Cohort hit its application cap — admins should decide to raise it or close.
  [NOTIFICATION_EVENTS.APPLICATION_CAPACITY_REACHED]: {
    type: 'intake',
    audience: 'admin',
    preferenceKey: 'application_capacity_reached',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.TASK_SUBMITTED]: {
    type: 'task',
    audience: 'mentor',
    preferenceKey: 'task_submitted',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.SUBMISSION_REVIEWED]: {
    type: 'feedback',
    audience: 'mentee',
    preferenceKey: 'submission_reviewed',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.FEEDBACK_SENT]: {
    type: 'feedback',
    audience: 'mentee',
    preferenceKey: 'feedback_sent',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.TASK_ASSIGNED]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'task_assigned',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.ROADMAP_ADVANCED]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'task_assigned',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.TASK_DEADLINE_APPROACHING]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'deadline_approaching',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.CHAT_MESSAGE_NEW]: {
    type: 'message',
    audience: 'any',
    preferenceKey: 'message_received',
    channels: { inApp: true, email: false, chat: true }
  },
  [NOTIFICATION_EVENTS.MENTEE_ENROLLED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'enrollment_updates',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.MENTOR_ASSIGNED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'mentor_assignment',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.PROGRAM_UPDATED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'program_updates',
    channels: { inApp: true, email: true, chat: false }
  },
  // Cohort-review deletion lock: admins get notified of unlock requests; mentors
  // get the approve/decline outcome. New preferenceKeys default to on.
  [NOTIFICATION_EVENTS.REVIEW_UNLOCK_REQUESTED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'review_unlock_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.REVIEW_UNLOCK_HANDLED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'review_unlock_handled',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'deadline_passed',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.ACCOUNT_CREATED_WELCOME]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'account_welcome',
    channels: { inApp: false, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.PASSWORD_RESET]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'password_reset',
    channels: { inApp: false, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.WEEKLY_PROGRESS_REPORT]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'weekly_progress_report',
    channels: { inApp: false, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.EXTENSION_REQUESTED]: {
    type: 'task',
    audience: 'mentor',
    preferenceKey: 'extension_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.EXTENSION_HANDLED]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'extension_handled',
    channels: { inApp: true, email: true, chat: false }
  },
  // A logged delay was turned down, so it will not count in the mentee's favour.
  [NOTIFICATION_EVENTS.DELAY_REJECTED]: {
    type: 'task',
    audience: 'mentee',
    preferenceKey: 'delay_rejected',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.MENTOR_NUDGE]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'mentor_nudge',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.COMMUNITY_MENTION]: {
    type: 'message',
    audience: 'any',
    preferenceKey: 'community_mention',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.COMMUNITY_REPLY]: {
    type: 'message',
    audience: 'any',
    preferenceKey: 'community_reply',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.COMMUNITY_KUDOS]: {
    type: 'message',
    audience: 'any',
    preferenceKey: 'community_kudos',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.COMMUNITY_ANSWER_ACCEPTED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'community_answer_accepted',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.COMPLETION_READY_FOR_SIGNOFF]: {
    type: 'milestone',
    audience: 'mentor',
    preferenceKey: 'completion_ready_for_signoff',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.PROGRAM_COMPLETED]: {
    type: 'milestone',
    audience: 'any',
    preferenceKey: 'program_completed',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.CERTIFICATE_AWARDED]: {
    type: 'milestone',
    audience: 'mentee',
    preferenceKey: 'certificate_awarded',
    channels: { inApp: true, email: true, chat: false }
  },
  // "Your mentees have been graded — check the grades before they go out."
  // Emailed as well as belled: it carries a deadline and the mentor may not
  // open Pathment that day.
  [NOTIFICATION_EVENTS.CERTIFICATE_VERIFICATION_REQUESTED]: {
    type: 'milestone',
    audience: 'mentor',
    preferenceKey: 'certificate_verification_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  // "You may send now." The mentor cannot act before this arrives, so it is
  // emailed as well as belled.
  [NOTIFICATION_EVENTS.CERTIFICATE_CLAN_APPROVED]: {
    type: 'milestone',
    audience: 'mentor',
    preferenceKey: 'certificate_clan_approved',
    channels: { inApp: true, email: true, chat: false }
  },
  // ── System Pool ────────────────────────────────────────────────────────────
  // Candidate: qualifying work was given to them. Same preference as any task.
  [NOTIFICATION_EVENTS.POOL_WORK_ASSIGNED]: {
    type: 'task',
    audience: 'any',
    preferenceKey: 'task_assigned',
    channels: { inApp: true, email: true, chat: false }
  },
  // Candidate: invitation not accepted / work due soon / gone quiet.
  [NOTIFICATION_EVENTS.POOL_REMINDER]: {
    type: 'task',
    audience: 'any',
    preferenceKey: 'deadline_approaching',
    channels: { inApp: true, email: true, chat: false }
  },
  // Pool reviewers: work is waiting. In-app only — a pool of hundreds would
  // otherwise mail every reviewer hundreds of times.
  [NOTIFICATION_EVENTS.POOL_WORK_SUBMITTED]: {
    type: 'task',
    audience: 'admin',
    preferenceKey: 'pool_work_submitted',
    channels: { inApp: true, email: false, chat: false }
  },
  // Candidate: their qualifying work was approved or needs changes.
  [NOTIFICATION_EVENTS.POOL_WORK_REVIEWED]: {
    type: 'feedback',
    audience: 'any',
    preferenceKey: 'submission_reviewed',
    channels: { inApp: true, email: true, chat: false }
  },
  // Pool operators: something needs a human — shortlist ready, a tie at the
  // cutoff, reviews outstanding, a placement that failed.
  [NOTIFICATION_EVENTS.POOL_ATTENTION]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'pool_attention',
    channels: { inApp: true, email: true, chat: false }
  },
  // A connected app (Edorax) refused the workspace's saved keys, so everything
  // behind it has stopped until an admin reconnects. Once per incident.
  [NOTIFICATION_EVENTS.APP_KEYS_REJECTED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'app_keys_rejected',
    channels: { inApp: true, email: true, chat: false }
  },
  // Candidate: the final outcome (selected and placed / waitlisted / not
  // selected). Always worth an email; it is the answer they are waiting for.
  [NOTIFICATION_EVENTS.POOL_OUTCOME]: {
    type: 'milestone',
    audience: 'any',
    preferenceKey: 'pool_outcome',
    channels: { inApp: true, email: true, chat: false }
  },
  // Mentor: selected candidates are suggested for their clan, so they can get
  // ready before the placement lands (which sends its own new-mentee notice).
  // Once per course task, to the round's mentors (mentor bell) and the
  // programme's round admins (admin bell). Governed by the same switch as
  // "A mentee submits a task": finishing a course is the hand-in.
  [NOTIFICATION_EVENTS.ROUND_COURSE_COMPLETED]: {
    type: 'task',
    audience: 'mentor',
    preferenceKey: 'task_submitted',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.POOL_INCOMING_MENTEES]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'pool_incoming_mentees',
    channels: { inApp: true, email: true, chat: false }
  },
  // "That clan has signed off." Tells the admin a clan is clear to issue.
  [NOTIFICATION_EVENTS.CERTIFICATE_VERIFICATION_COMPLETED]: {
    type: 'milestone',
    audience: 'admin',
    preferenceKey: 'certificate_verification_completed',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.MENTOR_FEEDBACK_REQUESTED]: {
    type: 'feedback',
    audience: 'mentee',
    preferenceKey: 'mentor_feedback_requested',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.MEETING_CANCELLED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'meeting_cancelled',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.MEETING_BOOKED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'meeting_booked',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.MEETING_REMINDER]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'meeting_reminder',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.CROSS_CLAN_ASSIGNED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'cross_clan_assigned',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.NEW_MENTEE_IN_CLAN]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'new_mentee_in_clan',
    channels: { inApp: true, email: true, chat: false }
  },
  /**
   * The mentee's way into their clan's group chat.
   *
   * Sent to the person who was just added, and only when the clan actually has
   * a link — there is nothing to say otherwise. The link was already collected
   * from mentors and admins and already emailed to people invited from
   * scratch, but somebody added to a clan with an existing account was told
   * nothing at all, so the group they were expected to be in was a thing
   * somebody had to remember to paste to them.
   */
  [NOTIFICATION_EVENTS.CLAN_GROUP_CHAT]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'clan_group_chat',
    channels: { inApp: true, email: true, chat: false }
  },
  /**
   * A mentee moved, with their work, into another clan (Move clans in the
   * handover pool, or scripts/merge-clans-into-clan.js): why, that nothing was
   * lost, and the new clan's WhatsApp group when it has one. Sent instead of
   * the group-chat invite, so a move is one email, not two.
   */
  [NOTIFICATION_EVENTS.CLAN_MOVED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'clan_moved',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.CLAN_JOIN_REQUEST_RECEIVED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'clan_join_request_received',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.CLAN_JOIN_REQUEST_DECIDED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'clan_join_request_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  // Mentor asked for a fresh standing clan after program close — admins decide
  // in the notification drawer (Approve / Reject).
  [NOTIFICATION_EVENTS.STANDING_CLAN_REQUEST_CREATED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'standing_clan_request_created',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.STANDING_CLAN_REQUEST_DECIDED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'standing_clan_request_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  // Another mentor asks THIS clan to take one of their mentees. Always in-app;
  // the email is dispatched with emailOnlyIfOffline so someone who is already in
  // the app just gets the bell (see notificationOrchestrator.dispatch).
  [NOTIFICATION_EVENTS.MENTEE_TRANSFER_REQUESTED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'mentee_transfer_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  // The outcome, back to the requester (and to the mentee once they've moved).
  [NOTIFICATION_EVENTS.MENTEE_TRANSFER_DECIDED]: {
    type: 'system',
    // Dual-use: the decision goes to the requesting mentor AND to the moved
    // mentee, so the per-notification actionUrl resolves the audience.
    audience: 'any',
    preferenceKey: 'mentee_transfer_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  // The mentee asks to be moved. Goes to the admins of THEIR programme, who
  // are the only ones who decide these - a mentor cannot approve a request to
  // be moved out of their own clan. Email as well as the bell: the mentee is
  // waiting on a human, and an unseen request is the whole failure mode.
  [NOTIFICATION_EVENTS.CLAN_CHANGE_REQUESTED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'clan_change_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  // The answer, back to the mentee who asked. Approved or denied, they hear
  // it: a request that disappears silently is worse than a no.
  [NOTIFICATION_EVENTS.CLAN_CHANGE_DECIDED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'clan_change_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.TOP_PERFORMER_NOMINATED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'top_performer_nominated',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.TOP_PERFORMER_DECIDED]: {
    type: 'system',
    // Dual-use: the nominating mentor hears either way; a mentee only hears
    // when they have won, so a decline never reaches the person it is about.
    audience: 'any',
    preferenceKey: 'top_performer_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.PROMOTION_NOMINATED]: {
    type: 'system',
    // Dual-use: nomination/awaiting → admins; "you're now a co-mentor" → the
    // promoted person (mentor-view). actionUrl resolves each per recipient.
    audience: 'any',
    preferenceKey: 'promotion_nominated',
    channels: { inApp: true, email: true, chat: false }
  },
  // A mentee looks inactive and is suggested for pausing (to the mentor).
  [NOTIFICATION_EVENTS.MENTEE_PAUSE_SUGGESTED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'mentee_pause_suggested',
    channels: { inApp: true, email: false, chat: false }
  },
  // A mentee was paused (in-app + email): what it means + ask a mentor to resume.
  [NOTIFICATION_EVENTS.MENTEE_PAUSED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'mentee_paused',
    channels: { inApp: true, email: true, chat: false }
  },
  // Win-back reminder to a paused mentee (in-app + email, the Zomato model).
  [NOTIFICATION_EVENTS.MENTEE_REENGAGE]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'mentee_reengage',
    channels: { inApp: true, email: true, chat: false }
  },
  // A paused mentee re-engaged and is back to active (to the mentor).
  [NOTIFICATION_EVENTS.MENTEE_RETURNED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'mentee_returned',
    channels: { inApp: true, email: true, chat: false }
  },
  /*
   * Somebody in the handover pool needs a clan. Goes to every mentor in the
   * programme, which is the point - the pool only works if the people who
   * could take them find out without being asked one by one. In-app only: it
   * is an opportunity, not an obligation, and a cohort closing would otherwise
   * email every mentor once per mentee.
   */
  [NOTIFICATION_EVENTS.HANDOVER_POOL_PUSHED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'handover_pool_pushed',
    channels: { inApp: true, email: false, chat: false }
  },
  // They have actually moved now, so this one does reach them by email: it
  // changes who their mentor is and where their work lives.
  [NOTIFICATION_EVENTS.HANDOVER_POOL_CLAIMED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'handover_pool_claimed',
    channels: { inApp: true, email: true, chat: false }
  },
  // A new feedback/bug report was submitted (to admins, in-app only).
  [NOTIFICATION_EVENTS.FEEDBACK_SUBMITTED]: {
    type: 'system',
    audience: 'admin',
    preferenceKey: 'feedback_submitted',
    channels: { inApp: true, email: false, chat: false }
  },
  // A reporter's feedback changed status (to the reporter — could be anyone).
  [NOTIFICATION_EVENTS.FEEDBACK_STATUS_UPDATED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'feedback_status_updated',
    channels: { inApp: true, email: true, chat: false }
  },
  // Recurring review scheduled / reminder — in-app only here; the calendar
  // invite email (+ .ics) is enqueued directly by reviewScheduleService.
  [NOTIFICATION_EVENTS.REVIEW_SCHEDULED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'review_scheduled',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.REVIEW_REMINDER]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'review_reminder',
    channels: { inApp: true, email: false, chat: false }
  },
  // Absence credits: a credit used, a fine added, a payment recorded, a
  // correction. It is about the mentee's money, so it is emailed every time.
  [NOTIFICATION_EVENTS.ABSENCE_CREDITS_UPDATE]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'absence_credits_update',
    channels: { inApp: true, email: true, chat: false }
  },
  // A mentee says they paid, or where they pay changed: for whoever handles the clan's money.
  [NOTIFICATION_EVENTS.ABSENCE_PAYMENT_SENT]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'absence_payment_sent',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.ABSENCE_LEAVE_REQUESTED]: {
    type: 'system',
    audience: 'mentor',
    preferenceKey: 'absence_leave_requested',
    channels: { inApp: true, email: true, chat: false }
  },
  [NOTIFICATION_EVENTS.ABSENCE_LEAVE_DECIDED]: {
    type: 'system',
    audience: 'mentee',
    preferenceKey: 'absence_leave_decided',
    channels: { inApp: true, email: true, chat: false }
  },
  // The workspace starting to use absence credits.
  [NOTIFICATION_EVENTS.ABSENCE_CREDITS_ACCESS]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'absence_credits_access',
    channels: { inApp: true, email: true, chat: false }
  },
  // Admin-hosted meeting invite / reminder — in-app only here; the calendar
  // invite email (+ .ics) is enqueued directly by adminMeetingService.
  [NOTIFICATION_EVENTS.ADMIN_MEETING_INVITE]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'admin_meeting_invite',
    channels: { inApp: true, email: false, chat: false }
  },
  [NOTIFICATION_EVENTS.ADMIN_MEETING_REMINDER]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'admin_meeting_reminder',
    channels: { inApp: true, email: false, chat: false }
  },
  // Group discussion meeting scheduled - in-app here; the invite email with the
  // calendar .ics is enqueued directly by discussionMeetingService.
  [NOTIFICATION_EVENTS.DISCUSSION_MEETING_SCHEDULED]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'discussion_meeting_scheduled',
    channels: { inApp: true, email: false, chat: false }
  },
  // 10 minutes before: in-app for whoever is on the platform, email for whoever
  // is not (the service splits them by live socket). Also the went-live nudge.
  [NOTIFICATION_EVENTS.DISCUSSION_MEETING_REMINDER]: {
    type: 'system',
    audience: 'any',
    preferenceKey: 'discussion_meeting_reminder',
    channels: { inApp: true, email: true, chat: false }
  }
};

/**
 * The role a notification's action link belongs to, from its URL namespace
 * (`/mentor/...` → mentor). Returns null for role-neutral or missing URLs. This
 * is the primary, per-notification signal — the whole app is route-partitioned
 * by role, so the URL namespace IS the role context.
 */
function deriveAudienceFromUrl(actionUrl) {
  if (!actionUrl || typeof actionUrl !== 'string') return null;
  const seg = actionUrl.split('?')[0].split('/').filter(Boolean)[0];
  if (seg === 'mentor' || seg === 'mentee' || seg === 'admin') return seg;
  return null;
}

/**
 * The audience to STORE on a notification, resolved at dispatch:
 *   1. the concrete actionUrl's role (per-recipient-correct, even when one event
 *      fans out to several roles), else
 *   2. the event's declared matrix audience, else
 *   3. 'any' (always shown — the safe default, never hides anything).
 */
function resolveAudience(eventKey, actionUrl) {
  const fromUrl = deriveAudienceFromUrl(actionUrl);
  if (fromUrl) return fromUrl;
  const declared = NOTIFICATION_MATRIX[eventKey] && NOTIFICATION_MATRIX[eventKey].audience;
  return declared && NOTIFICATION_AUDIENCES.includes(declared) ? declared : 'any';
}

/**
 * User-facing email notification categories - the emailable, NON-transactional
 * events a person can toggle in Settings. Each `key` is the preferenceKey the
 * orchestrator checks in `emailNotifications`. (Transactional mail - password
 * reset, account welcome - is intentionally excluded; it always sends.)
 */
const EMAIL_PREFERENCE_CATEGORIES = [
  { group: 'Tasks', key: 'task_assigned', label: 'A task is assigned to me' },
  { group: 'Tasks', key: 'task_submitted', label: 'A mentee submits a task' },
  { group: 'Tasks', key: 'deadline_approaching', label: 'A task deadline is approaching' },
  { group: 'Tasks', key: 'deadline_passed', label: 'A task deadline has passed' },
  { group: 'Tasks', key: 'extension_requested', label: 'An extension is requested' },
  { group: 'Tasks', key: 'extension_handled', label: 'My extension request is handled' },
  { group: 'Feedback', key: 'submission_reviewed', label: 'My submission is reviewed' },
  { group: 'Feedback', key: 'feedback_sent', label: 'I receive feedback' },
  { group: 'Program', key: 'enrollment_updates', label: 'Enrollment updates' },
  { group: 'Program', key: 'mentor_assignment', label: 'A mentor is assigned' },
  { group: 'Program', key: 'program_updates', label: 'Program updates' },
  { group: 'Program', key: 'meeting_booked', label: 'A 1:1 is booked' },
  { group: 'Program', key: 'meeting_cancelled', label: 'A 1:1 is cancelled' },
  { group: 'Program', key: 'meeting_reminder', label: 'A 1:1 meeting reminder is sent (30m before)' },
  { group: 'Program', key: 'discussion_meeting_scheduled', label: 'A group discussion meeting is scheduled for me' },
  { group: 'Program', key: 'discussion_meeting_reminder', label: 'A group discussion meeting starts in 10 minutes (when I am not on Pathment)' },
  { group: 'Program', key: 'cross_clan_assigned', label: 'I\'m asked to cover or help another clan' },
  { group: 'Program', key: 'new_mentee_in_clan', label: 'A new mentee joins my clan' },
  { group: 'Program', key: 'promotion_nominated', label: 'A mentee is nominated for promotion (admins)' },
  { group: 'Program', key: 'standing_clan_request_created', label: 'A mentor requests a standing clan (admins)' },
  { group: 'Absence credits', key: 'absence_credits_update', label: 'An absence credit, fine or payment of mine changes' },
  { group: 'Absence credits', key: 'absence_leave_decided', label: 'My leave request is answered' },
  { group: 'Absence credits', key: 'absence_payment_sent', label: 'A mentee sends a payment, or payment details change' },
  { group: 'Absence credits', key: 'absence_leave_requested', label: 'A mentee asks for leave' },
  { group: 'Absence credits', key: 'absence_credits_access', label: 'Absence credits are requested or ready' },
  { group: 'Milestones', key: 'completion_ready_for_signoff', label: 'Completion is ready for sign-off' },
  { group: 'Milestones', key: 'program_completed', label: 'A program is completed' },
  { group: 'Milestones', key: 'certificate_awarded', label: 'A certificate is awarded to me' },
  { group: 'Digests', key: 'weekly_progress_report', label: 'Weekly progress report' },
  { group: 'Program', key: 'mentee_returned', label: 'A paused mentee returns to my clan' },
  { group: 'Program', key: 'mentee_reengage', label: 'Reminders to come back when I\'m paused' },
  { group: 'Program', key: 'feedback_status_updated', label: 'Updates on my feedback / bug reports' },
  { group: 'Program', key: 'app_keys_rejected', label: 'A connected app stops accepting our keys (admins)' },
  { group: 'Selection pools', key: 'pool_attention', label: 'A selection pool needs my decision (pool operators)' },
  { group: 'Selection pools', key: 'pool_outcome', label: 'The outcome of a selection pool I am in' }
];

module.exports = {
  NOTIFICATION_EVENTS,
  NOTIFICATION_MATRIX,
  NOTIFICATION_AUDIENCES,
  EMAIL_PREFERENCE_CATEGORIES,
  deriveAudienceFromUrl,
  resolveAudience
};
