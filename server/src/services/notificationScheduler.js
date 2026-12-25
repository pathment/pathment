const { Op } = require('sequelize');
const { models } = require('../db');
const notificationOrchestrator = require('./notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');

/** The in-app titles the deadline notices are stored under; the chain check matches on them. */
const TOLD_TITLE = { approaching: 'Task deadline approaching', passed: 'Task deadline passed' };

/** How long after a deadline we still open the subject. Older ones are history, not news. */
const PASSED_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The most deadline notices of one kind a workspace sends per run; the rest go out next run. */
const MAX_PER_RUN = 200;

const formatDueDate = (date) => {
  try {
    const d = new Date(date);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[d.getUTCMonth()];
    const day = d.getUTCDate();
    const year = d.getUTCFullYear();
    let hours = d.getUTCHours();
    const minutes = String(d.getUTCMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    return `${month} ${day}, ${year} at ${hours}:${minutes} ${ampm} UTC`;
  } catch (e) {
    return date ? String(date) : 'N/A';
  }
};

class NotificationScheduler {
  start() {
    const intervalMs = Number(process.env.NOTIFICATION_SCHEDULER_INTERVAL_MS || 60 * 60 * 1000);

    // Run once after startup.
    this.run().catch((error) => {
      console.error('notification scheduler startup run failed:', error.message);
    });

    setInterval(() => {
      this.run().catch((error) => {
        console.error('notification scheduler run failed:', error.message);
      });
    }, intervalMs);
  }

  async run() {
    return require('../utils/workspaceExecution').forEachWorkspace(() => this.runWorkspace());
  }

  async runWorkspace() {
    await this.sendMeetingReminders();
    await this.notifyDeadlineApproaching();
    await this.notifyDeadlinePassed();
    await this.sendWeeklyProgressReports();
    await this.sendReengagementReminders();
    await this.runReviewSchedules();
    await this.runAdminMeetings();
    await this.runRecurringScheduleTasks();
    await this.runPoolReminders();
  }

  /**
   * System Pool reminders (invitation / due soon / inactivity). The generic
   * deadline jobs above never see pool work — the AssignedTask default scope
   * hides it — so the pool's own policy decides when its candidates hear.
   */
  async runPoolReminders() {
    try {
      const sent = await require('./poolReminderService').tick();
      const total = Object.values(sent).reduce((s, n) => s + n, 0);
      if (total) console.log(`[scheduler] sent ${total} pool reminder(s)`, sent);
    } catch (error) {
      console.error('[scheduler] pool reminder tick failed:', error.message);
    }
  }

  /** Recurring schedule tasks: materialize upcoming occurrences from mentee schedule slots. */
  async runRecurringScheduleTasks() {
    try {
      await require('./recurringSlotMaterializer').tick();
    } catch (error) {
      console.error('[scheduler] recurring schedule task tick failed:', error.message);
    }
    try {
      await require('./mealTalksService').tick();
    } catch (error) {
      console.error('[scheduler] meal talks tick failed:', error.message);
    }
  }

  /** Recurring cohort reviews: materialise upcoming occurrences + send invites/reminders. */
  async runReviewSchedules() {
    try {
      await require('./reviewScheduleService').tick();
    } catch (error) {
      console.error('[scheduler] review schedule tick failed:', error.message);
    }
    // Yesterday's reviews nobody pressed Finish on.
    try {
      const closed = await require('./cohortReviewService').closeStaleSessions();
      if (closed) console.log(`[scheduler] closed ${closed} unfinished review(s) from earlier days`);
    } catch (error) {
      console.error('[scheduler] closing stale reviews failed:', error.message);
    }
    // After closing, so a review closed for the mentor starts its 24 hours now.
    try {
      const { posted, reversed } = await require('./absenceCreditLedgerService').tick();
      if (posted || reversed) console.log(`[scheduler] absence credits: ${posted} posted, ${reversed} reversed`);
    } catch (error) {
      console.error('[scheduler] absence credits failed:', error.message);
    }
  }

  /** Admin-hosted meetings: send 24h/1h reminders + auto-end stale meetings. */
  async runAdminMeetings() {
    try {
      await require('./adminMeetingService').tick();
    } catch (error) {
      console.error('[scheduler] admin meeting tick failed:', error.message);
    }
  }

  /** Win-back reminders to paused mentees, on the configured cadence. */
  async sendReengagementReminders() {
    try {
      const pauseService = require('./mentorshipPauseService');
      const sent = await pauseService.runReengagement();
      if (sent) console.log(`[scheduler] sent ${sent} re-engagement reminder(s)`);
    } catch (error) {
      console.error('re-engagement reminder run failed:', error.message);
    }
  }

  async sendMeetingReminders() {
    try {
      const now = new Date();
      // Look for meetings starting in ~30 minutes (covering [29m, 31m] to ensure overlap with 1m scheduler interval)
      const minTime = new Date(now.getTime() + 29 * 60 * 1000);
      const maxTime = new Date(now.getTime() + 31 * 60 * 1000);

      const meetings = await models.ScheduledMeeting.findAll({
        where: {
          startsAt: {
            [Op.gte]: minTime,
            [Op.lte]: maxTime
          },
          status: 'scheduled'
        },
        include: [
          { model: models.User, as: 'mentor', attributes: ['id', 'firstName', 'lastName'] },
          { model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName'] }
        ]
      });

      for (const meeting of meetings) {
        const mentor = meeting.mentor;
        const mentee = meeting.mentee;
        if (!mentor || !mentee) continue;

        const formattedTime = `${meeting.day} at ${meeting.time}`;

        // Send to Mentee
        await notificationOrchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.MEETING_REMINDER,
          recipients: [{ userId: mentee.id }],
          payload: {
            title: 'Your review meeting starts in 30 minutes!',
            message: `Your Pathment review meeting is about to begin. Join on time so you don't miss it.`,
            actionUrl: '/mentee/meetings',
            actionLabel: 'Join Meeting',
            relatedEntityType: 'scheduled_meeting',
            relatedEntityId: meeting.id,
            emailSubject: 'Pathment: Your review meeting starts in 30 minutes!',
            emailText: `Hi ${mentee.firstName || ''}, your Pathment review meeting with ${mentor.firstName} ${mentor.lastName} is booked for ${formattedTime}. Join on time so you don't miss it.`
          },
          dedupe: {
            relatedEntityType: 'meeting_reminder',
            relatedEntityId: meeting.id
          }
        });

        // Send to Mentor
        await notificationOrchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.MEETING_REMINDER,
          recipients: [{ userId: mentor.id }],
          payload: {
            title: 'Your review meeting starts in 30 minutes!',
            message: `Your Pathment review meeting is about to begin. Join on time so you don't miss it.`,
            actionUrl: '/mentor/schedules',
            actionLabel: 'Join Meeting',
            relatedEntityType: 'scheduled_meeting',
            relatedEntityId: meeting.id,
            emailSubject: 'Pathment: Your review meeting starts in 30 minutes!',
            emailText: `Hi ${mentor.firstName || ''}, your Pathment review meeting with ${mentee.firstName} ${mentee.lastName} is booked for ${formattedTime}. Join on time so you don't miss it.`
          },
          dedupe: {
            relatedEntityType: 'meeting_reminder',
            relatedEntityId: meeting.id
          }
        });
      }
    } catch (error) {
      console.error('[scheduler] send meeting reminders failed:', error.message);
    }
  }

  /**
   * The tasks in `tasks` whose earlier copy already got the notification
   * titled `title`.
   *
   * Moving a mentee to another clan copies each of their tasks into the new
   * clan as a new row, chained to the old one by `continuedFromTaskId`. The
   * per-task dedupe saw the copy as a stranger, so a mentee was told again,
   * months late, about a deadline they had already been told about (14 such
   * emails after the Female's clan move of 2026-12-11). The title tells
   * "approaching" from "passed": both are of type `task`.
   *
   * Told means an in-app notice OR an email on record: old in-app notices get
   * cleared, and in production most of the earlier tasks' notices were gone
   * while their emails were still in the queue.
   *
   * With `self`, a task told about under its own id counts too.
   */
  async chainAlreadyTold(tasks, title, emailType, { self = false } = {}) {
    const told = new Set();
    const copies = tasks.filter((t) => t.continuedFromTaskId);
    const asked = self ? tasks : copies;
    if (!asked.length) return told;

    const ancestorsOf = new Map(asked.map((t) => [t.id, self ? [t.id] : []]));
    let frontier = new Map(copies.map((t) => [t.id, t.continuedFromTaskId]));
    // A copy of a copy is a later move; ten moves is far past any real chain.
    for (let depth = 0; depth < 10 && frontier.size; depth += 1) {
      for (const [copyId, parentId] of frontier) ancestorsOf.get(copyId).push(parentId);
      const parents = await models.AssignedTask.findAll({
        where: { id: { [Op.in]: [...new Set(frontier.values())] } },
        attributes: ['id', 'continuedFromTaskId'],
      });
      const parentOf = new Map(parents.map((p) => [p.id, p.continuedFromTaskId]));
      const next = new Map();
      for (const [copyId, parentId] of frontier) {
        const up = parentOf.get(parentId);
        if (up && !ancestorsOf.get(copyId).includes(up)) next.set(copyId, up);
      }
      frontier = next;
    }

    const ancestors = [...new Set([...ancestorsOf.values()].flat())];
    const notes = await models.Notification.findAll({
      where: { relatedEntityType: 'assigned_task', relatedEntityId: { [Op.in]: ancestors }, title },
      attributes: ['userId', 'relatedEntityId'],
    });
    const seen = new Set(notes.map((n) => `${n.userId}:${n.relatedEntityId}`));
    // EmailQueue carries no organizationId attribute, so the tenant hook does
    // not scope it; the task ids and mentee ids asked about are this
    // workspace's own, which is what keeps this to the workspace.
    const emails = await models.EmailQueue.findAll({
      where: {
        emailType,
        recipientId: { [Op.in]: [...new Set(asked.map((t) => t.menteeId))] },
        'metadata.relatedEntityId': { [Op.in]: ancestors },
      },
      attributes: ['recipientId', 'metadata'],
    });
    for (const e of emails) seen.add(`${e.recipientId}:${e.metadata?.relatedEntityId}`);
    for (const t of asked) {
      if (ancestorsOf.get(t.id).some((a) => seen.has(`${t.menteeId}:${a}`))) told.add(t.id);
    }
    return told;
  }

  /** Unfinished tasks whose deadline falls in `dueDate`. */
  openTasksDue(dueDate, options = {}) {
    return models.AssignedTask.findAll({
      where: {
        dueDate,
        status: { [Op.in]: ['assigned', 'in_progress', 'submitted', 'revision_needed'] }
      },
      include: [
        { model: models.User, as: 'mentee', attributes: ['id', 'firstName'] },
        { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['id', 'title'] }
      ],
      ...options
    });
  }

  /**
   * Unfinished tasks due in `dueDate` whose mentee has not had this notice yet.
   * Not limited here: a limit on the query let 200 told tasks fill every run
   * and hide whatever came due behind them.
   */
  async untoldTasksDue(dueDate, title, emailType) {
    const due = await this.openTasksDue(dueDate, { order: [['dueDate', 'ASC']] });
    const told = await this.chainAlreadyTold(due, title, emailType, { self: true });
    return due.filter((task) => !told.has(task.id));
  }

  /**
   * The tasks in `tasks` whose mentee is not reminded: they already handed the
   * work in, or they are paused in its clan, and paused people get no reminders
   * until they are back (config/membership). Their mentor still hears.
   */
  async quietForMentee(tasks) {
    const seats = await models.ClanMembership.findAll({
      where: { role: 'mentee', status: 'paused', userId: { [Op.in]: [...new Set(tasks.map((t) => t.menteeId))] } },
      attributes: ['userId', 'clanId'],
    });
    const paused = new Set(seats.map((s) => `${s.userId}:${s.clanId}`));
    const quiet = tasks.filter((t) => t.status === 'submitted' || paused.has(`${t.menteeId}:${t.clanId}`));
    return new Set(quiet.map((t) => t.id));
  }

  async notifyDeadlineApproaching() {
    const now = new Date();
    const next24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const untold = await this.untoldTasksDue(
      { [Op.gte]: now, [Op.lte]: next24h }, TOLD_TITLE.approaching, NOTIFICATION_EVENTS.TASK_DEADLINE_APPROACHING
    );
    const quiet = await this.quietForMentee(untold);
    const tasks = untold.filter((task) => !quiet.has(task.id)).slice(0, MAX_PER_RUN);

    for (const task of tasks) {
      const taskTitle = task.titleOverride || task.roadmapTask?.title || 'Task';
      const dueDateFormatted = formatDueDate(task.dueDate);
      const menteeName = task.mentee?.firstName || 'there';

      const emailBodyHtml = `
<table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 20px;">
  <tr>
    <td style="padding:16px 20px;background:#fffbeb;border:1px solid #fef3c7;border-radius:10px;">
      <!-- Status Badge -->
      <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 12px;">
        <tr>
          <td style="padding:4px 8px;background:#fef3c7;border-radius:4px;color:#d97706;font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;">
            Approaching
          </td>
        </tr>
      </table>
      
      <!-- Task Title -->
      <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;font-weight:700;">
        ${taskTitle}
      </h3>
      
      <!-- Details -->
      <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;font-size:14px;color:#475569;">
        <tr>
          <td width="80" style="padding:4px 0;font-weight:600;color:#64748b;">Deadline:</td>
          <td style="padding:4px 0;color:#0f172a;">${dueDateFormatted}</td>
        </tr>
        <tr>
          <td width="80" style="padding:4px 0;font-weight:600;color:#64748b;">Status:</td>
          <td style="padding:4px 0;color:#d97706;font-weight:600;">Due Soon</td>
        </tr>
      </table>
    </td>
  </tr>
</table>

<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#475569;">
  Hi ${menteeName}, the deadline for this task is approaching. Please make sure to complete your work and submit it before the deadline to keep your progress on track.
</p>
      `;

      const emailPlainBody = `Task: ${taskTitle}\nDeadline: ${dueDateFormatted}\nStatus: Due Soon\n\nHi ${menteeName}, the deadline for this task is approaching. Please make sure to complete your work and submit it before the deadline to keep your progress on track.`;

      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.TASK_DEADLINE_APPROACHING,
        recipients: [{ userId: task.menteeId }],
        payload: {
          title: TOLD_TITLE.approaching,
          message: `"${taskTitle}" is due soon.`,
          actionUrl: `/mentee/tasks/${task.id}`,
          actionLabel: 'Open Task',
          relatedEntityType: 'assigned_task',
          relatedEntityId: task.id,
          emailSubject: 'Pathment: Task deadline approaching',
          emailBodyHtml,
          emailPlainBody
        },
        dedupe: {
          relatedEntityType: 'assigned_task',
          relatedEntityId: task.id,
          title: TOLD_TITLE.approaching
        }
      });
    }
  }

  async notifyDeadlinePassed() {
    const now = new Date();
    const recentFrom = new Date(now.getTime() - PASSED_WINDOW_MS);

    const untold = await this.untoldTasksDue(
      { [Op.gte]: recentFrom, [Op.lt]: now }, TOLD_TITLE.passed, NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED
    );
    // Older tasks keep the wide dedupe, where any notice about the task counts.
    // Matching on the title here would announce every old overdue task at once,
    // months late.
    const older = await this.openTasksDue({ [Op.lt]: recentFrom }, { limit: MAX_PER_RUN });
    const alreadyTold = await this.chainAlreadyTold(older, TOLD_TITLE.passed, NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED);
    const quiet = await this.quietForMentee([...untold, ...older]);
    // A quiet mentee is never told, so their tasks come up again every run.
    // They go last, or they would use up the limit for everybody else.
    const recent = [
      ...untold.filter((task) => !quiet.has(task.id)),
      ...untold.filter((task) => quiet.has(task.id))
    ].slice(0, MAX_PER_RUN);
    const recentIds = new Set(recent.map((task) => task.id));

    for (const task of [...recent, ...older]) {
      if (alreadyTold.has(task.id)) continue;
      const dedupe = {
        relatedEntityType: 'assigned_task',
        relatedEntityId: task.id,
        ...(recentIds.has(task.id) ? { title: TOLD_TITLE.passed } : {})
      };
      const taskTitle = task.titleOverride || task.roadmapTask?.title || 'Task';
      const dueDateFormatted = formatDueDate(task.dueDate);
      const menteeName = task.mentee?.firstName || 'there';

      const emailBodyHtml = `
<table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 20px;">
  <tr>
    <td style="padding:16px 20px;background:#fef2f2;border:1px solid #fee2e2;border-radius:10px;">
      <!-- Status Badge -->
      <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 12px;">
        <tr>
          <td style="padding:4px 8px;background:#fee2e2;border-radius:4px;color:#dc2626;font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;">
            Overdue
          </td>
        </tr>
      </table>
      
      <!-- Task Title -->
      <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;font-weight:700;">
        ${taskTitle}
      </h3>
      
      <!-- Details -->
      <table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;font-size:14px;color:#475569;">
        <tr>
          <td width="80" style="padding:4px 0;font-weight:600;color:#64748b;">Deadline:</td>
          <td style="padding:4px 0;color:#0f172a;">${dueDateFormatted}</td>
        </tr>
        <tr>
          <td width="80" style="padding:4px 0;font-weight:600;color:#64748b;">Status:</td>
          <td style="padding:4px 0;color:#dc2626;font-weight:600;">Passed</td>
        </tr>
      </table>
    </td>
  </tr>
</table>

<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#475569;">
  Hi ${menteeName}, the deadline for this task has passed. If you need more time, please request an extension in Pathment or reach out to your mentor.
</p>
      `;

      const emailPlainBody = `Task: ${taskTitle}\nDeadline: ${dueDateFormatted}\nStatus: Passed\n\nHi ${menteeName}, the deadline for this task has passed. If you need more time, please request an extension in Pathment or reach out to your mentor.`;

      // In-app & Email for mentee
      if (!quiet.has(task.id)) {
        await notificationOrchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED,
          recipients: [{ userId: task.menteeId }],
          payload: {
            title: TOLD_TITLE.passed,
            message: `Deadline passed for "${taskTitle}".`,
            actionUrl: `/mentee/tasks/${task.id}`,
            actionLabel: 'Open Task',
            relatedEntityType: 'assigned_task',
            relatedEntityId: task.id,
            emailSubject: 'Pathment: Submission deadline passed',
            emailBodyHtml,
            emailPlainBody
          },
          dedupe
        });
      }

      // Full channels for mentor
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.SUBMISSION_DEADLINE_PASSED,
        recipients: [{ userId: task.mentorId }],
        payload: {
          title: TOLD_TITLE.passed,
          message: `Deadline passed for "${taskTitle}".`,
          actionUrl: `/mentor/tasks/${task.id}/feedback`,
          actionLabel: 'Review Task',
          relatedEntityType: 'assigned_task',
          relatedEntityId: task.id,
          emailSubject: 'Pathment: Submission deadline passed'
        },
        dedupe
      });
    }
  }

  async sendWeeklyProgressReports() {
    const day = Number(process.env.WEEKLY_REPORT_DAY || 1); // 1 Monday
    const hour = Number(process.env.WEEKLY_REPORT_HOUR_UTC || 8);
    const now = new Date();

    if (now.getUTCDay() !== day || now.getUTCHours() !== hour) {
      return;
    }

    const mentees = await models.User.findAll({
      where: { status: 'active' },
      include: [{ model: models.MenteeProfile, as: 'menteeProfile', attributes: [], required: true }],
      attributes: ['id', 'firstName']
    });

    for (const mentee of mentees) {
      const enrollments = await models.Enrollment.findAll({
        where: {
          menteeId: mentee.id,
          status: { [Op.in]: ['matched', 'active', 'pending_completion'] }
        },
        attributes: ['overallProgressPercentage']
      });

      if (!enrollments.length) {
        continue;
      }

      const avg = Math.round(
        enrollments.reduce((sum, e) => sum + (Number(e.overallProgressPercentage) || 0), 0) /
        enrollments.length
      );

      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.WEEKLY_PROGRESS_REPORT,
        recipients: [{ userId: mentee.id }],
        payload: {
          title: 'Weekly progress report',
          message: `Your current average progress is ${avg}%. Keep going!`,
          emailSubject: 'Your weekly Pathment progress report',
          emailText: `Hi ${mentee.firstName || ''}, your average program progress this week is ${avg}%.`
        },
        dedupe: {
          relatedEntityType: 'weekly_progress_report',
          relatedEntityId: `${mentee.id}:${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`
        }
      });
    }
  }

}

module.exports = new NotificationScheduler();
