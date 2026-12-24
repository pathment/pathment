const { Op } = require('sequelize');
const { uploadToCloudinary, deleteFromCloudinary } = require('../utils/cloudinaryUpload');
const { originalName, rawFilenameOverride } = require('../utils/uploadName');
const { models } = require('../db');
const { NotFoundError, ForbiddenError, ValidationError } = require('../utils/errors/errorTypes');
const notificationOrchestrator = require('./notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { endOfDayInZone } = require('../utils/timezone');
const authzService = require('./authzService');
const mentorshipPauseService = require('./mentorshipPauseService');
const { PERMISSIONS } = require('../config/permissions');
const { pointsForDifficulty } = require('../config/points');
const { toStringList, toBoolean } = require('../utils/multipartFields');
const clanLifecycleService = require('./clanLifecycleService');
const gamificationService = require('./gamificationService');
const { isProgrammeClan } = require('../config/clanKinds');

/**
 * Max points for a review. Prefer the assignment's pointsBase when a mentor set
 * a task value; otherwise the difficulty curve. Approval may award up to this.
 */
function taskStandardPoints(task) {
  const assigned = Number(task?.pointsBase);
  if (Number.isFinite(assigned) && assigned > 0) return Math.round(assigned);
  const step = Number(task?.roadmapTask?.pointsBase);
  if (Number.isFinite(step) && step > 0) return Math.round(step);
  return pointsForDifficulty(task?.roadmapTask?.difficulty);
}

/** Block mentor writes on frozen cohort clans; standing + unscoped legacy stay allowed. */
async function assertWritableClanForMentorReview(clanId) {
  if (!clanId) return;
  const clan = await models.Clan.findByPk(clanId, { attributes: ['kind', 'frozenAt'] });
  // Only a programme clan freezes when its programme closes.
  if (clan && isProgrammeClan(clan) && clan.frozenAt) {
    throw new ForbiddenError('This cohort clan is historical. Reviews are view-only.');
  }
}

class SubmissionService {
  /** Shared by quiz/interview review writes — frozen cohort clans stay view-only. */
  assertClanWritableForReview(clanId) {
    return assertWritableClanForMentorReview(clanId);
  }

  /**
   * Submit task with files and rich text content
   */
  async submitTaskWithFiles(taskId, menteeId, submissionData, files = []) {
    await clanLifecycleService.assertTaskWritable(taskId);
    // withPoolWork: a System Pool candidate hands in qualifying work through
    // this same path. Safe to open — ownership is checked just below.
    const task = await models.AssignedTask.scope('withPoolWork').findByPk(taskId, {
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['type', 'title'] }],
    });

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    if (task.menteeId !== menteeId) {
      throw new ForbiddenError('This task is not assigned to you');
    }

    if (task.status === 'completed') {
      throw new ValidationError('Task is already completed');
    }

    /**
     * An item the mentee put on their own plan has nothing to submit.
     *
     * It is a real task so that it keeps the progress log and the clan scoping,
     * but it was never the mentor's to approve. Without this guard a mentee
     * could push their own "read chapter 3" into the approvals queue, and a
     * queue that fills with other people's private to-dos stops being read.
     */
    if (task.selfAssigned) {
      throw new ValidationError('This is your own item. Tick it off on your plan instead of submitting it.');
    }

    // Interview and quiz tasks are ONLY completed through their own runners
    // (which create their own submission). A plain "Submit Work" submission must
    // never attach to them — otherwise a stale client / bookmarked submit page
    // lets a mentee pile generic text submissions onto an interview or quiz.
    const taskType = task.typeOverride || task.roadmapTask?.type;
    if (taskType === 'interview' || taskType === 'quiz') {
      throw new ValidationError(`This is a ${taskType} task. Complete it through the ${taskType}, not a work submission.`);
    }
    // Course tasks complete themselves when the course is finished on the provider.
    if (taskType === 'course') {
      throw new ValidationError('This is a course task. It completes automatically when you finish the course.');
    }
    // A mentor's own Video task is a video presentation: the work is the video,
    // an uploaded recording or a link to one. A roadmap 'video' step means
    // "watch this", so it is left alone. Checked before anything is uploaded,
    // so a refused hand-in stores nothing.
    if (taskType === 'video' && task.isCustomTask && !toBoolean(submissionData.extensionRequested)) {
      const hasVideoFile = files.some((file) => String(file.mimetype || '').startsWith('video/'));
      if (!hasVideoFile && !toStringList(submissionData.submissionUrls).length) {
        throw new ValidationError('Add your presentation video: upload the recording or paste a link to it.');
      }
    }

    // Upload files to Cloudinary
    // PDFs and documents must use 'raw' so Cloudinary delivers them via
    // /raw/upload/ - using 'auto' maps PDFs to the image pipeline
    // (/image/upload/) which requires signing and returns 401.
    const getCloudinaryResourceType = (mimetype) => {
      if (mimetype.startsWith('video/')) return 'video';
      if (mimetype.startsWith('image/')) return 'image';
      return 'raw'; // application/pdf and all other document types
    };

    const uploadedFiles = [];
    for (const file of files) {
      try {
        const resourceType = getCloudinaryResourceType(file.mimetype);
        // A document keeps its name and extension, or it downloads as an
        // extension-less "file_xxxxx" the computer cannot open.
        const result = await uploadToCloudinary(
          file.buffer,
          `pathment/submissions/${taskId}`,
          resourceType,
          resourceType === 'raw' ? { filename_override: rawFilenameOverride(file) } : {}
        );
        console.log('[Cloudinary] upload result:', {
          public_id: result.public_id,
          secure_url: result.secure_url,
          resource_type: result.resource_type,
          type: result.type,
          access_mode: result.access_mode
        });

        uploadedFiles.push({
          fileName: originalName(file),
          fileUrl: result.secure_url,
          fileType: file.mimetype,
          fileSizeBytes: file.size,
          cloudinaryPublicId: result.public_id
        });
      } catch (error) {
        console.error('Error uploading file:', error);
        const detail = error?.message ? ` (${error.message})` : '';
        throw new ValidationError(
          `Could not upload "${file.originalname}"${detail}. Check the file type and size (max 10MB), then try again.`
        );
      }
    }

    // Get the current maximum version for this task
    const existingSubmissions = await models.TaskSubmission.findAll({
      where: { assignedTaskId: taskId },
      attributes: ['version'],
      order: [['version', 'DESC']],
      limit: 1
    });

    const currentMaxVersion = existingSubmissions.length > 0 ? existingSubmissions[0].version : 0;
    const newVersion = currentMaxVersion + 1;

    // Filter out dangerous URI schemes (javascript:, data:, vbscript:) on submitted links
    const safeSubmissionUrls = toStringList(submissionData.submissionUrls).filter((u) => {
      const normalized = String(u).replace(/[\u0000-\u001f\u007f\s]+/g, '').toLowerCase();
      return !/^(javascript|data|vbscript|file):/i.test(normalized);
    });

    // Create submission
    const wantsExtension = toBoolean(submissionData.extensionRequested);
    const submission = await models.TaskSubmission.create({
      assignedTaskId: taskId,
      version: newVersion,
      submissionText: submissionData.submissionText || '',
      submissionUrls: safeSubmissionUrls,
      status: 'pending',
      extensionRequested: wantsExtension,
      extensionReason: submissionData.extensionReason || null,
      extensionDays: submissionData.extensionDays || null,
      extensionStatus: wantsExtension ? 'pending' : null
    });

    // Save file attachments
    for (const fileData of uploadedFiles) {
      await models.TaskSubmissionFile.create({
        submissionId: submission.id,
        ...fileData
      });
    }

    // Update task status (persist time-spent the mentee reported, if any)
    const reportedHours = Number(submissionData.timeSpentHours);
    await task.update({
      status: 'submitted',
      submittedAt: new Date(),
      currentSubmissionVersion: newVersion,
      startedAt: task.startedAt || new Date(),
      isLate: task.dueDate && new Date() > new Date(task.dueDate),
      ...(Number.isFinite(reportedHours) && reportedHours > 0 ? { timeSpentHours: reportedHours } : {})
    });

    // Qualifying work in the System Pool stops here: no mentorship to resume,
    // no roadmap to advance (a pool task may reuse a roadmap step, and advancing
    // would hand the candidate that roadmap's NEXT step as ordinary work), no
    // mentor to notify — the pool's reviewers hear instead.
    if (task.poolMemberId) {
      await require('./poolWorkEvents').onSubmitted(task, { submissionId: submission.id, version: newVersion });
      return this.getSubmissionById(submission.id, { includePoolWork: true });
    }

    // Re-engagement: a paused mentee who submits work has come back → resume.
    mentorshipPauseService.autoResumeIfPaused(task.menteeId, 'submitted work', task.clanId).catch(() => { });

    // Assign the next roadmap step NOW (at submission), not at approval — so the
    // mentee has work to do while the mentor reviews. Within-roadmap only;
    // roadmap completion + chaining to a linked next roadmap still happen on
    // approval. Non-fatal; never block the submission on it.
    if (task.roadmapTaskId) {
      require('./linearRoadmapService').advanceOnSubmission(task.menteeId, task.roadmapTaskId)
        .catch((err) => console.error('Roadmap advance-on-submission failed (non-fatal):', err.message));
    }

    /**
     * A repeating item rolls forward at SUBMISSION too, for exactly the reason
     * the roadmap advances here: a daily habit the mentee has already done must
     * not wait on how fast their mentor gets to it. Tomorrow's copy is
     * tomorrow's obligation; if changes are asked for, those belong to THIS
     * occurrence, which is still open and still theirs to fix.
     *
     * The spawner moves the rule onto the successor and never throws, so the
     * approval hook further down becomes a no-op rather than a second copy.
     */
    // Awaited, unlike the roadmap advance above: the spawner already swallows
    // its own errors and returns null, so awaiting cannot fail the submission —
    // and it means the next occurrence is there before the mentee's plan
    // reloads, rather than racing it.
    if (task.repeatRule) {
      await require('./scheduleBoardService').spawnNextOccurrence(task);
    }

    // Return complete submission with files
    const fullSubmission = await this.getSubmissionById(submission.id);

    const submitter = await models.User.findByPk(task.menteeId, { attributes: ['firstName', 'lastName'] });
    const submitterName = submitter ? `${submitter.firstName} ${submitter.lastName}`.trim() : 'A mentee';
    const submittedTitle = fullSubmission.assignedTask?.roadmapTask?.title || 'a task';
    const isResubmission = newVersion > 1;

    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.TASK_SUBMITTED,
      recipients: [{ userId: task.mentorId }],
      payload: {
        title: `${submitterName} submitted work to review`,
        message: `${submitterName} ${isResubmission ? 'resubmitted' : 'submitted'} “${submittedTitle}”${isResubmission ? ` (v${newVersion})` : ''}. Review it when you can.`,
        // Lands on the Approvals "To review" tab and auto-opens the review drawer.
        actionUrl: `/mentor/approvals?task=${task.id}`,
        actionLabel: 'Review submission',
        relatedEntityType: 'task_submission',
        relatedEntityId: submission.id,
        emailSubject: `${submitterName} submitted “${submittedTitle}” for review`,
        clanId: task.clanId || null,
      },
      dedupe: {
        relatedEntityType: 'task_submitted',
        relatedEntityId: submission.id
      }
    });

    return fullSubmission;
  }

  /**
   * Request extension for a task
   */
  async requestExtension(taskId, menteeId, extensionData) {
    await clanLifecycleService.assertTaskWritable(taskId);
    const task = await models.AssignedTask.findByPk(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    if (task.menteeId !== menteeId) {
      throw new ForbiddenError('This task is not assigned to you');
    }

    if (task.status === 'completed') {
      throw new ValidationError('Cannot request extension for completed task');
    }

    // Check if there's already a pending extension request
    const latestSubmission = await models.TaskSubmission.findOne({
      where: {
        assignedTaskId: taskId
      },
      order: [['version', 'DESC']]
    });

    if (latestSubmission && latestSubmission.extensionStatus === 'pending') {
      throw new ValidationError('Extension request already pending');
    }

    // Create a submission with extension request
    const version = (latestSubmission ? latestSubmission.version : 0) + 1;
    const submission = await models.TaskSubmission.create({
      assignedTaskId: taskId,
      version,
      submissionText: extensionData.reason || 'Extension request',
      status: 'pending',
      extensionRequested: true,
      extensionReason: extensionData.reason,
      extensionDays: extensionData.days,
      extensionStatus: 'pending'
    });

    const fullSubmission = await this.getSubmissionById(submission.id);

    //  ADD: Send notification to mentor
    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.EXTENSION_REQUESTED,
      recipients: [{ userId: task.mentorId }],
      payload: {
        title: 'Extension request received',
        message: `${fullSubmission.assignedTask?.mentee?.firstName || 'Mentee'} requested an extension for "${fullSubmission.assignedTask?.roadmapTask?.title || 'a task'}" for ${extensionData.days || 'additional'} days.`,
        actionUrl: `/mentor/tasks/${task.id}/feedback`,
        actionLabel: 'Review Request',
        relatedEntityType: 'task_submission',
        relatedEntityId: submission.id,
        emailSubject: 'Pathment: Extension request from mentee',
        clanId: task.clanId || null,
      },
      dedupe: {
        relatedEntityType: 'extension_requested',
        relatedEntityId: submission.id
      }
    });

    return fullSubmission;
  }
  /**
   * Approve or reject extension request
   */
  async handleExtensionRequest(submissionId, mentorId, approved, newDueDate = null) {
    const submission = await models.TaskSubmission.findByPk(submissionId, {
      include: [{
        model: models.AssignedTask,
        as: 'assignedTask'
      }]
    });

    if (!submission) {
      throw new NotFoundError('Submission not found');
    }
    await clanLifecycleService.assertTaskWritable(submission.assignedTask);

    if (!(await authzService.canActOnTask(mentorId, submission.assignedTask, PERMISSIONS.TASK_REVIEW))) {
      throw new ForbiddenError('You do not have permission to act on this task');
    }
    await assertWritableClanForMentorReview(submission.assignedTask?.clanId);

    if (!submission.extensionRequested) {
      throw new ValidationError('This is not an extension request');
    }

    if (submission.extensionStatus !== 'pending') {
      throw new ValidationError('Extension request already processed');
    }

    // Resolve the request AND drop it out of the pending approvals queue: an
    // extension request is a 'pending' TaskSubmission, so once handled we mark it
    // 'superseded' (it carries no work to review). Any earlier real work
    // submission for the task that's still pending then re-surfaces for review.
    await submission.update({
      status: 'superseded',
      extensionStatus: approved ? 'approved' : 'rejected',
      reviewedAt: new Date()
    });

    let finalDueDate = newDueDate;
    if (approved) {
      // Target calendar date: the mentor-chosen date, or +3 days from current due.
      let targetDate = newDueDate;
      if (!targetDate) {
        const currentDueDate = new Date(submission.assignedTask.dueDate);
        currentDueDate.setDate(currentDueDate.getDate() + 3);
        targetDate = currentDueDate.toISOString().split('T')[0];
      }
      // Anchor the deadline to END OF DAY in the MENTEE's timezone, so "due
      // June 10" is their whole June 10 - not UTC midnight (the prior evening
      // in the Americas). Stored as a true UTC instant.
      const menteeSettings = await models.UserSettings.findOne({
        where: { userId: submission.assignedTask.menteeId }, attributes: ['timezone']
      });
      const menteeTz = menteeSettings?.timezone || 'UTC';
      const dueInstant = endOfDayInZone(String(targetDate).split('T')[0], menteeTz);
      finalDueDate = dueInstant || targetDate;

      // Recompute lateness against the NEW deadline. The mentee may have already
      // submitted (and been flagged late) before requesting the extension — once
      // we push the due date past that submission, it's no longer late, so clear
      // the stale flag. If they haven't submitted yet, leave it (submit recomputes).
      const at = submission.assignedTask;
      const updateFields = { dueDate: finalDueDate };
      if (at.submittedAt) {
        updateFields.isLate = new Date(at.submittedAt) > new Date(finalDueDate);
      }
      await at.update(updateFields);
    }

    //  ADD: Send notification to mentee
    const updatedSubmission = await this.getSubmissionById(submissionId);

    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.EXTENSION_HANDLED,
      recipients: [{ userId: submission.assignedTask.menteeId }],
      payload: {
        title: approved ? 'Extension approved' : 'Extension request rejected',
        message: approved
          ? `Your extension request for "${updatedSubmission.assignedTask?.roadmapTask?.title || 'task'}" was approved. New due date: ${finalDueDate instanceof Date ? finalDueDate.toISOString().split('T')[0] : finalDueDate}`
          : `Your extension request for "${updatedSubmission.assignedTask?.roadmapTask?.title || 'task'}" was rejected.`,
        actionUrl: `/mentee/tasks/${submission.assignedTask.id}`,
        actionLabel: 'View Task',
        relatedEntityType: 'task_submission',
        relatedEntityId: submission.id,
        emailSubject: `Pathment: Extension ${approved ? 'approved' : 'rejected'}`,
        clanId: submission.assignedTask.clanId || null,
      },
      dedupe: {
        relatedEntityType: 'extension_handled',
        relatedEntityId: submission.id
      }
    });

    return updatedSubmission;
  }

  /**
   * Review task submission with detailed feedback
   */
  /**
   * `opts.asSystem` is for the system marking work itself (an auto-graded
   * quiz), never for a person: it skips the reviewer check. Only internal
   * callers pass it; no route does.
   */
  async reviewSubmission(submissionId, mentorId, reviewData, opts = {}) {
    const submission = await models.TaskSubmission.findByPk(submissionId, {
      include: [{
        // withPoolWork: System Pool work is reviewed through this same path.
        // Opening it is safe because canActOnTask demands pool.review for it.
        model: models.AssignedTask.scope('withPoolWork'),
        as: 'assignedTask',
        include: [{
          model: models.RoadmapTask,
          as: 'roadmapTask'
        }]
      }]
    });

    if (!submission || !submission.assignedTask) {
      throw new NotFoundError('Submission not found');
    }
    await clanLifecycleService.assertTaskWritable(submission.assignedTask);

    const task = submission.assignedTask;
    const isPoolWork = Boolean(task.poolMemberId);

    if (!opts.asSystem && !(await authzService.canActOnTask(mentorId, task, PERMISSIONS.TASK_REVIEW))) {
      throw new ForbiddenError('You do not have permission to review this submission');
    }
    await assertWritableClanForMentorReview(task.clanId);

    if (submission.status !== 'pending' && submission.status !== 'reviewing') {
      throw new ValidationError('Submission cannot be reviewed in current status');
    }

    const {
      rating,
      feedbackText,
      inlineFeedback,
      isApproved,
      revisionNotes,
      criteriaMet,
      pointsAwarded,
      pointsPercent,
      decision,
      checkedCriteria
    } = reviewData;

    // Derive the explicit decision when not provided (keeps the 4-decision
    // model and the legacy isApproved boolean in sync).
    const resolvedDecision = decision || (isApproved ? 'approved' : 'changes');

    // Validate rating
    if (rating < 0 || rating > 5) {
      throw new ValidationError('Rating must be between 0 and 5');
    }

    // Cap = assignment pointsBase (mentor-set) or roadmap/difficulty default.
    // Mentor may award up to that max on approval (XP + coins via existing flow).
    const standardPoints = taskStandardPoints(task);

    // Create feedback
    const feedbackType = inlineFeedback && inlineFeedback.length > 0 ? 'both' : 'general';

    await models.TaskFeedback.create({
      assignedTaskId: task.id,
      submissionId: submission.id,
      mentorId,
      feedbackText,
      inlineFeedback: inlineFeedback || null,
      rating,
      isApproved,
      revisionNotes: isApproved ? null : revisionNotes,
      criteriaMet: criteriaMet || null,
      decision: resolvedDecision,
      checkedCriteria: checkedCriteria || null,
      feedbackType
    });

    // Update submission status
    await submission.update({
      status: isApproved ? 'approved' : 'revision_needed',
      reviewedAt: new Date()
    });

    // Update task
    const updateData = {
      status: isApproved ? 'completed' : 'revision_needed',
      finalRating: rating
    };

    if (isApproved) {
      updateData.completedAt = new Date();
      // The mentor may award up to the task's standard max (never more, so the
      // leaderboard stays ungameable) and down to 0 when the work fell short.
      // An absolute `pointsAwarded` wins; otherwise `pointsPercent` (0–100) of THIS
      // task's max — handy for bulk review across tasks of different difficulty.
      // Defaults to full when neither is sent.
      const requested = Number(pointsAwarded);
      const pct = Number(pointsPercent);
      const clamp = (n) => Math.max(0, Math.min(standardPoints, Math.round(n)));
      updateData.pointsAwarded = Number.isFinite(requested)
        ? clamp(requested)
        : Number.isFinite(pct)
          ? clamp(standardPoints * pct / 100)
          : standardPoints;
    } else {
      updateData.revisionCount = task.revisionCount + 1;
    }

    // System Pool work never earns points: candidates are not in a clan yet, and
    // their pool score comes from review ratings and quiz results instead.
    const poolWorkEvents = isPoolWork ? require('./poolWorkEvents') : null;
    if (isPoolWork && isApproved) updateData.pointsAwarded = 0;

    await task.update(updateData);

    // Qualifying work stops here. Everything below is mentorship: advancing a
    // roadmap, repeats, enrollment progress, streaks, badges, mentor stats, and
    // notifications worded and linked for the mentee portal. None of it applies
    // to someone who is not in a clan yet.
    if (isPoolWork) {
      await poolWorkEvents.onReviewed(task, {
        submissionId: submission.id, isApproved, title: task.roadmapTask?.title || 'your work',
      });
      return submission;
    }

    // The NEXT within-roadmap step was already assigned at submission time (so
    // the mentee wasn't idle). advanceOnApproval still runs here to (a) safety-
    // net that assignment (idempotent — no double-assign), and (b) finalize the
    // roadmap on the LAST step: mark it complete and chain to a linked next
    // roadmap. Runs before the stats recompute so a completed last step doesn't
    // momentarily read 100% and flag ready-to-complete before the chain fires.
    if (isApproved) {
      try {
        const linearRoadmapService = require('./linearRoadmapService');
        await linearRoadmapService.advanceOnApproval(task.menteeId, task.roadmapTaskId);
      } catch (err) {
        console.error('Roadmap auto-advance failed (non-fatal):', err.message);
      }
    }

    /**
     * A repeating item that has just been approved rolls forward here.
     *
     * Approval is the ONLY place work-for-review becomes complete, so it is the
     * only place a mentor-set repeat can produce its next occurrence — the
     * planner's own tick deliberately refuses to finish reviewable work. The
     * spawner never throws and moves the rule onto the successor, so an
     * approval processed twice cannot create two.
     */
    if (isApproved && task.repeatRule) {
      await require('./scheduleBoardService').spawnNextOccurrence(task);
    }

    // Update enrollment task stats so tasksCompleted/tasksTotal/overallProgressPercentage stay current
    const taskService = require('./taskService');
    await taskService.updateEnrollmentTaskStats(task.enrollmentId);

    // Keep gamification and mentee-profile progress in sync when a task is approved.
    if (isApproved) {
      await this.updateMenteeGamificationProgress(task.menteeId);

      const pointsToAward = updateData.pointsAwarded;

      try {
        if (pointsToAward > 0) {
          await gamificationService.awardPoints(
            task.menteeId,
            pointsToAward,
            'task_completed',
            task.id,
            `Task completed: "${task.roadmapTask?.title || task.id}"`
          );
        }

        await gamificationService.updateStreak(task.menteeId);

        // Re-check badges using the assignment's clan/enrollment (not UI clan).
        let programId = null;
        if (task.enrollmentId) {
          const enrollment = await models.Enrollment.findByPk(task.enrollmentId, {
            attributes: ['programId'],
            skipOrganizationScope: true,
          });
          programId = enrollment?.programId || null;
        }
        await gamificationService.checkAndAwardBadges(task.menteeId, {
          organizationId: task.organizationId,
          programId,
          clanId: task.clanId || null,
        });
      } catch (gamificationError) {
        // Do not fail review flow if gamification side-effects fail.
        console.error('[Gamification] reviewSubmission side-effect failed:', {
          submissionId,
          taskId: task.id,
          menteeId: task.menteeId,
          error: gamificationError.message
        });
      }
    }

    // Update mentor stats + mentor auto-badges (reviews_given / tasks_approved).
    await this.updateMentorReviewStats(mentorId);
    try {
      await gamificationService.checkAndAwardBadges(mentorId);
    } catch (err) {
      console.error('[Gamification] mentor badge check after review failed:', err.message);
    }

    // The task's roadmapTask is already loaded on `submission.assignedTask` at the
    // top of this method, so the title comes for free — no need to re-run the
    // heavy 7-table getSubmissionById join just to notify (that read was a big
    // chunk of this endpoint's latency, and the client ignores the response body).
    const reviewedTitle = task.roadmapTask?.title || 'your task';
    const ratingNum = Number(rating);
    const ratingStr = Number.isFinite(ratingNum) && ratingNum > 0 ? `${ratingNum % 1 === 0 ? ratingNum : ratingNum.toFixed(1)}★` : null;

    await notificationOrchestrator.dispatch({
      eventKey: NOTIFICATION_EVENTS.SUBMISSION_REVIEWED,
      recipients: [{ userId: task.menteeId }],
      payload: {
        title: isApproved ? `“${reviewedTitle}” approved` : `Changes requested on “${reviewedTitle}”`,
        message: isApproved
          ? `Your mentor approved “${reviewedTitle}”${ratingStr ? ` · ${ratingStr}` : ''}. Nice work - keep the momentum going.`
          : `Your mentor asked for another pass on “${reviewedTitle}”. Read their notes and resubmit when ready.`,
        actionUrl: `/mentee/tasks/${task.id}`,
        actionLabel: isApproved ? 'See review' : 'View notes & resubmit',
        relatedEntityType: 'task_submission',
        relatedEntityId: submission.id,
        emailSubject: isApproved ? `Approved: “${reviewedTitle}”` : `Revision requested: “${reviewedTitle}”`,
        clanId: task.clanId || null,
      },
      dedupe: {
        relatedEntityType: 'submission_reviewed',
        relatedEntityId: submission.id
      }
    });

    if (feedbackText && String(feedbackText).trim()) {
      const reviewer = await models.User.findByPk(mentorId, { attributes: ['firstName', 'lastName'] });
      const reviewerName = reviewer ? `${reviewer.firstName} ${reviewer.lastName}`.trim() : 'Your mentor';
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.FEEDBACK_SENT,
        recipients: [{ userId: task.menteeId }],
        payload: {
          title: `${reviewerName} left you feedback`,
          message: `New feedback on “${reviewedTitle}”. Take a look when you get a moment.`,
          actionUrl: `/mentee/tasks/${task.id}`,
          actionLabel: 'Read feedback',
          relatedEntityType: 'task_feedback',
          relatedEntityId: submission.id,
          emailSubject: `${reviewerName} left feedback on “${reviewedTitle}”`,
          clanId: task.clanId || null,
        },
        dedupe: {
          relatedEntityType: 'feedback_sent',
          relatedEntityId: submission.id
        }
      });
    }

    // The client only checks for success (it reloads / redirects), so return the
    // in-hand submission rather than re-reading the full joined row.
    return submission;
  }

  /**
   * Edit an already-submitted review: correct the feedback text, inline notes,
   * rating, and (for an approved task) the points awarded — WITHOUT changing the
   * decision. The original decision stands (approved stays approved, revision
   * stays revision); this is for fixing a review, not redoing it. Only the
   * mentor who wrote the review may edit it. When the points change on an
   * approved task we reconcile the difference with gamification so the mentee's
   * running total stays correct.
   */
  async editReview(submissionId, mentorId, reviewData) {
    const submission = await models.TaskSubmission.findByPk(submissionId, {
      include: [{
        model: models.AssignedTask,
        as: 'assignedTask',
        include: [{ model: models.RoadmapTask, as: 'roadmapTask' }]
      }]
    });

    if (!submission) {
      throw new NotFoundError('Submission not found');
    }
    await clanLifecycleService.assertTaskWritable(submission.assignedTask);

    if (submission.status !== 'approved' && submission.status !== 'revision_needed') {
      throw new ValidationError('Only a reviewed submission can be edited');
    }

    const task = submission.assignedTask;

    // The latest feedback row for this submission is the review being edited.
    const feedback = await models.TaskFeedback.findOne({
      where: { submissionId: submission.id },
      order: [['createdAt', 'DESC']]
    });

    if (!feedback) {
      throw new NotFoundError('No review found to edit');
    }

    // Only the mentor who wrote the review may edit it.
    if (feedback.mentorId !== mentorId) {
      throw new ForbiddenError('Only the mentor who wrote this review can edit it');
    }

    const isApproved = submission.status === 'approved';

    const {
      rating,
      feedbackText,
      inlineFeedback,
      revisionNotes,
      criteriaMet,
      checkedCriteria
    } = reviewData;

    if (rating !== undefined && rating !== null && (rating < 0 || rating > 5)) {
      throw new ValidationError('Rating must be between 0 and 5');
    }

    // Update the feedback row in place (only provided fields change).
    const nextFeedbackText = feedbackText !== undefined ? feedbackText : feedback.feedbackText;
    const nextInline = inlineFeedback !== undefined ? (inlineFeedback || null) : feedback.inlineFeedback;
    const nextRating = (rating !== undefined && rating !== null) ? rating : feedback.rating;
    await feedback.update({
      feedbackText: nextFeedbackText,
      inlineFeedback: nextInline,
      rating: nextRating,
      // Revision notes only apply to a revision decision; approved stays null.
      revisionNotes: isApproved ? null : (revisionNotes !== undefined ? revisionNotes : feedback.revisionNotes),
      criteriaMet: criteriaMet !== undefined ? (criteriaMet || null) : feedback.criteriaMet,
      checkedCriteria: checkedCriteria !== undefined ? (checkedCriteria || null) : feedback.checkedCriteria,
      feedbackType: (nextInline && nextInline.length > 0) ? 'both' : 'general'
    });

    // Keep the task's final rating in sync. Points are fixed by difficulty and
    // not editable here, so they are intentionally left untouched.
    await task.update({ finalRating: nextRating });

    // Refresh the mentee's avg rating (points are unchanged).
    await this.updateMenteeGamificationProgress(task.menteeId);

    // Mentor's average-rating stat may have shifted.
    await this.updateMentorReviewStats(mentorId);

    const edited = await this.getSubmissionById(submissionId);
    const editedTitle = edited.assignedTask?.roadmapTask?.title || 'your task';

    // Tell the mentee their feedback was updated (best-effort; never block).
    try {
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.FEEDBACK_SENT,
        recipients: [{ userId: task.menteeId }],
        payload: {
          title: `Your mentor updated their feedback`,
          message: `The review on “${editedTitle}” was updated. Take a look when you get a moment.`,
          actionUrl: `/mentee/tasks/${task.id}`,
          actionLabel: 'Read feedback',
          relatedEntityType: 'task_feedback',
          relatedEntityId: submission.id,
          emailSubject: `Updated feedback on “${editedTitle}”`,
          clanId: task.clanId || null,
        },
        dedupe: {
          relatedEntityType: 'feedback_edited',
          relatedEntityId: submission.id
        }
      });
    } catch (notifyError) {
      console.error('[editReview] mentee notification failed (non-fatal):', notifyError.message);
    }

    return edited;
  }

  /**
   * Get submission by ID with all related data
   */
  async getSubmissionById(submissionId, { includePoolWork = false } = {}) {
    const submission = await models.TaskSubmission.findByPk(submissionId, {
      include: [
        {
          // System Pool work is only reachable by callers that opt in and then
          // authorise it themselves (the pool and candidate services).
          model: includePoolWork ? models.AssignedTask.scope('withPoolWork') : models.AssignedTask,
          as: 'assignedTask',
          include: [
            {
              model: models.RoadmapTask,
              as: 'roadmapTask'
            },
            {
              model: models.User,
              as: 'mentee',
              attributes: ['id', 'firstName', 'lastName', 'email']
            },
            {
              model: models.User,
              as: 'mentor',
              attributes: ['id', 'firstName', 'lastName', 'email']
            }
          ]
        },
        {
          model: models.TaskSubmissionFile,
          as: 'files'
        },
        {
          model: models.TaskFeedback,
          as: 'feedback',
          include: [{
            model: models.User,
            as: 'mentor',
            attributes: ['id', 'firstName', 'lastName']
          }]
        }
      ]
    });

    // A submission whose task is hidden is pool work reached without opting in:
    // it does not exist for this caller (and the callers read assignedTask).
    if (!submission || !submission.assignedTask) {
      throw new NotFoundError('Submission not found');
    }

    return submission;
  }

  /**
   * Get all submissions for a task
   */
  async getTaskSubmissions(taskId, userId, userRole) {
    const task = await models.AssignedTask.findByPk(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Permissions (derived): the mentee sees their own task's submissions;
    // anyone else must be able to view the task (lead/co-mentor of the clan,
    // admin, or the assigning mentor).
    const isOwnerMentee = task.menteeId === userId;
    if (!isOwnerMentee && !(await authzService.canActOnTask(userId, task, [PERMISSIONS.MENTEE_VIEW, PERMISSIONS.TASK_REVIEW]))) {
      throw new ForbiddenError('Not authorized');
    }

    const submissions = await models.TaskSubmission.findAll({
      where: { assignedTaskId: taskId },
      include: [
        {
          model: models.TaskSubmissionFile,
          as: 'files'
        },
        {
          model: models.TaskFeedback,
          as: 'feedback',
          include: [{
            model: models.User,
            as: 'mentor',
            attributes: ['id', 'firstName', 'lastName']
          }]
        }
      ],
      order: [['version', 'DESC']]
    });

    return submissions;
  }

  /**
   * Delete file from submission
   */
  async deleteSubmissionFile(fileId, userId, userRole) {
    const file = await models.TaskSubmissionFile.findByPk(fileId, {
      include: [{
        model: models.TaskSubmission,
        as: 'submission',
        include: [{
          model: models.AssignedTask,
          as: 'assignedTask'
        }]
      }]
    });

    if (!file) {
      throw new NotFoundError('File not found');
    }

    const task = file.submission.assignedTask;

    // Only the owning mentee may delete their own pending submission files.
    if (task.menteeId !== userId) {
      throw new ForbiddenError('Not authorized');
    }

    if (file.submission.status !== 'pending') {
      throw new ValidationError('Cannot delete files from reviewed submissions');
    }

    // Delete from Cloudinary
    // Extract the full public_id from the URL: everything after /upload/v<ver>/
    // e.g. /raw/upload/v123/pathment/submissions/<id>/file_xxx.pdf → pathment/submissions/<id>/file_xxx
    try {
      const urlParts = file.fileUrl.split('/');
      const uploadIdx = urlParts.indexOf('upload');
      const publicIdWithExt = urlParts.slice(uploadIdx + 2).join('/');
      const publicId = publicIdWithExt.replace(/\.[^/.]+$/, '');
      const cloudinaryResourceType = (file.fileType || '').startsWith('video/') ? 'video'
        : (file.fileType || '').startsWith('image/') ? 'image'
          : 'raw';
      await deleteFromCloudinary(publicId, cloudinaryResourceType);
    } catch (error) {
      console.error('Error deleting from Cloudinary:', error);
    }

    await file.destroy();

    return { message: 'File deleted successfully' };
  }

  /**
   * Update mentor review statistics
   */
  async updateMentorReviewStats(mentorId) {
    const mentor = await models.MentorProfile.findOne({
      where: { userId: mentorId }
    });

    if (!mentor) return;

    const reviewedTasks = await models.AssignedTask.count({
      where: {
        mentorId,
        status: 'completed'
      }
    });

    await mentor.update({
      totalTasksReviewed: reviewedTasks
    });
  }

  /**
   * Recalculate mentee profile counters derived from assigned tasks.
   */
  async updateMenteeGamificationProgress(menteeId) {
    const menteeProfile = await models.MenteeProfile.findOne({
      where: { userId: menteeId }
    });

    if (!menteeProfile) return;

    const completedTasks = await models.AssignedTask.findAll({
      where: {
        menteeId,
        status: 'completed'
      },
      attributes: ['finalRating']
    });

    const totalTasksCompleted = completedTasks.length;

    const ratings = completedTasks
      .map((item) => item.finalRating)
      .filter((rating) => rating !== null && rating !== undefined)
      .map((rating) => parseFloat(rating))
      .filter((rating) => Number.isFinite(rating));

    const avgTaskRating = ratings.length > 0
      ? parseFloat((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length).toFixed(2))
      : 0;

    await menteeProfile.update({
      totalTasksCompleted,
      avgTaskRating
    });
  }

  /**
   * The `AssignedTask` filter for a mentor's review queues. The old `{ mentorId }`
   * only matched tasks THIS user assigned, so a co-mentor (the lead, not them, is
   * the task's `mentorId`) saw an empty Approvals queue even though they could
   * review each item. Scope instead to: tasks they assigned, OR tasks for mentees
   * in any clan where they hold `task.review` (lead/co-mentor/grant/cover) — and a
   * clan drops out if the lead revoked that co-mentor's review permission, so the
   * queue exactly mirrors what `canActOnTask` will let them act on.
   */
  async _reviewableTaskWhere(mentorId, extra = {}) {
    const user = await models.User.findByPk(mentorId, { attributes: ['id', 'role'] });
    const clauses = [{ mentorId }];
    if (user) {
      const clanIds = await authzService.clansWhereCan(user, PERMISSIONS.TASK_REVIEW);
      if (clanIds.length) {
        const ms = await models.ClanMembership.findAll({
          where: { clanId: { [Op.in]: clanIds }, status: 'active', role: 'mentee' },
          attributes: ['userId'],
        });
        // Never queue your own work: a co-mentor who is also a mentee of the clan
        // is in this roster, and `canActOnTask` will refuse to let them review it.
        const menteeIds = [...new Set(ms.map((m) => m.userId))].filter((id) => id !== mentorId);
        if (menteeIds.length) clauses.push({ menteeId: { [Op.in]: menteeIds } });
      }
    }
    return { ...extra, [Op.or]: clauses };
  }

  /**
   * Fallback clan attribution when AssignedTask.clanId is missing (legacy rows):
   * first active mentee membership in a clan this mentor runs. Prefer
   * `_clanOfTask` — membership alone is wrong for multi-clan mentees.
   */
  async _clanByMentee(mentorId, menteeIds = []) {
    const map = new Map();
    const cohortService = require('./cohortService');
    const { clanIds, clanNameById } = await cohortService.mentorClanMap(mentorId);
    if (!menteeIds.length || !clanIds.length) return { map, clanNameById };
    const rows = await models.ClanMembership.findAll({
      where: {
        clanId: { [Op.in]: clanIds },
        userId: { [Op.in]: menteeIds },
        status: 'active',
        role: 'mentee',
      },
      attributes: ['userId', 'clanId'],
    });
    for (const r of rows) {
      if (!map.has(r.userId)) map.set(r.userId, { id: r.clanId, name: clanNameById.get(r.clanId) || null });
    }
    return { map, clanNameById };
  }

  /**
   * Clan for the sidebar Approvals filter. Use the task's clanId (the clan the
   * work was assigned in) so a standing submission isn't tagged as the mentee's
   * completed cohort when they belong to both.
   */
  _clanOfTask(task, clanByMentee, clanNameById) {
    if (task?.clanId) {
      return { id: task.clanId, name: clanNameById?.get(task.clanId) || null };
    }
    return clanByMentee.get(task?.menteeId) || null;
  }

  /**
   * How many submissions are waiting on this mentor — the number behind the
   * sidebar "Approvals" badge. Deliberately mirrors the "To review" tab exactly:
   * work awaiting review of EVERY task type (project / assignment / interview /
   * quiz / video), collapsed to one per assignment, EXCLUDING pending extension
   * requests (those live in their own tab).
   *
   * Returns a per-clan breakdown alongside the total so the badge can follow the
   * sidebar clan switcher without a refetch. Lighter than the full queue: no
   * roadmap/user/settings includes, just the columns the count needs.
   */
  async getMentorApprovalsCount(mentorId) {
    const submissions = await models.TaskSubmission.findAll({
      where: { status: 'pending' },
      attributes: ['id', 'assignedTaskId', 'version', 'extensionRequested', 'extensionStatus'],
      include: [{
        model: models.AssignedTask,
        as: 'assignedTask',
        required: true,
        attributes: ['id', 'status', 'menteeId', 'clanId'],
        where: await this._reviewableTaskWhere(mentorId),
      }],
    });

    // Same shape as the queue: keep only the latest version per assignment, so a
    // resubmission doesn't count twice.
    const latestByTask = new Map();
    for (const s of submissions) {
      const t = s.assignedTask;
      const counts = t?.status === 'submitted' || Boolean(s.extensionRequested && s.extensionStatus === 'pending');
      if (!counts) continue;
      const prev = latestByTask.get(s.assignedTaskId);
      if (!prev || (s.version || 0) > (prev.version || 0)) latestByTask.set(s.assignedTaskId, s);
    }

    // Work to review only — an extension request is a separate tab/action.
    const toReview = [...latestByTask.values()]
      .filter((s) => !(s.extensionRequested && s.extensionStatus === 'pending'));

    const { map: clanByMentee, clanNameById } = await this._clanByMentee(
      mentorId,
      [...new Set(toReview.map((s) => s.assignedTask?.menteeId).filter(Boolean))]
    );

    const byClan = {};
    for (const s of toReview) {
      const clanId = this._clanOfTask(s.assignedTask, clanByMentee, clanNameById)?.id;
      if (clanId) byClan[clanId] = (byClan[clanId] || 0) + 1;
    }

    return { total: toReview.length, byClan };
  }

  /**
   * The mentor's approvals queue: pending submissions across their assigned
   * tasks, shaped for the review UI (criteria checklist + submission content).
   */
  async getMentorApprovalsQueue(mentorId) {
    return this.approvalRows(await this._reviewableTaskWhere(mentorId), { mentorId });
  }

  /**
   * The approvals queue, for any set of tasks.
   *
   * Pulled out of `getMentorApprovalsQueue` so a selection round can answer in
   * exactly this shape and reuse the mentor's own review screen rather than
   * growing a second one beside it. The mentor path passes its reviewable-task
   * filter and its id; a round passes `{ clanId, status: 'submitted' }` and no
   * mentor, because a round's work always carries its clan.
   */
  async approvalRows(taskWhere, { mentorId = null } = {}) {
    const submissions = await models.TaskSubmission.findAll({
      where: { status: 'pending' },
      include: [{
        model: models.AssignedTask,
        as: 'assignedTask',
        required: true,
        where: taskWhere,
        include: [
          { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title', 'type', 'description', 'deliverable', 'acceptanceCriteria', 'pointsBase', 'difficulty'] },
          { model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }
        ]
      },
      {
        model: models.TaskSubmissionFile,
        as: 'files',
        required: false,
        attributes: ['id', 'fileName', 'fileUrl', 'fileType', 'fileSizeBytes']
      }],
      order: [['submittedAt', 'ASC']]
    });

    // Two things belong in this queue: submitted work awaiting review, and a
    // pending extension request. An extension request creates a 'pending'
    // TaskSubmission but does NOT move the task into 'submitted' (the mentee
    // hasn't done the work yet), so filtering the query on task.status alone
    // dropped extension requests from the queue entirely. Keep either case.
    const reviewable = submissions.filter((s) =>
      s.assignedTask?.status === 'submitted' ||
      Boolean(s.extensionRequested && s.extensionStatus === 'pending')
    );

    // Collapse to ONE entry per assignment. A mentee can resubmit / request an
    // extension before review, and each of those creates a new TaskSubmission
    // version while older versions stay 'pending' — without this, the same task
    // shows up once per version in the queue (the "duplicate tasks" bug). We keep
    // the latest version (the mentee's most recent state); the mentor still sees
    // the full version thread when they open Review.
    const latestByTask = new Map();
    for (const s of reviewable) {
      const prev = latestByTask.get(s.assignedTaskId);
      if (!prev || (s.version || 0) > (prev.version || 0)) latestByTask.set(s.assignedTaskId, s);
    }
    const latest = [...latestByTask.values()]
      .sort((a, b) => new Date(a.submittedAt) - new Date(b.submittedAt));

    // A deadline is the MENTEE's calendar day (extensions anchor end-of-day in
    // their zone), so the client needs each mentee's timezone to show/seed dates
    // in the right calendar. One batched lookup, defaulting to UTC.
    const menteeIds = [...new Set(latest.map((s) => s.assignedTask?.menteeId).filter(Boolean))];
    const tzRows = menteeIds.length
      ? await models.UserSettings.findAll({ where: { userId: { [Op.in]: menteeIds } }, attributes: ['userId', 'timezone'] })
      : [];
    const tzByUser = new Map(tzRows.map((r) => [r.userId, r.timezone || 'UTC']));
    // Only needed to attribute work whose task has no clan (legacy rows), and
    // only a mentor has a clan map to fall back on.
    const { map: clanByMentee, clanNameById } = mentorId
      ? await this._clanByMentee(mentorId, menteeIds)
      : { map: new Map(), clanNameById: new Map() };

    return latest.map((s) => {
      const t = s.assignedTask;
      const m = t.mentee;
      return {
        submissionId: s.id,
        taskId: t.id,
        // Clan the work was assigned in (sidebar filter) — not "first membership".
        clan: this._clanOfTask(t, clanByMentee, clanNameById),
        // Stable peer-grouping key for the client's "group by task" view. Title
        // can be per-mentee overridden, so don't group by title.
        roadmapTaskId: t.roadmapTaskId || null,
        version: s.version,
        submissionText: s.submissionText,
        submissionUrls: s.submissionUrls || [],
        files: (s.files || []).map((f) => ({
          id: f.id,
          fileName: f.fileName,
          fileUrl: f.fileUrl,
          fileType: f.fileType,
          fileSizeBytes: f.fileSizeBytes,
        })),
        submittedAt: s.submittedAt,
        isLate: t.isLate,
        // Extension-request fields — lets the client split the queue into a
        // "To review" tab (work) and an "Extension requests" tab. A pending
        // extension request is a TaskSubmission with extensionRequested=true and
        // an unresolved extensionStatus.
        isExtensionRequest: Boolean(s.extensionRequested && s.extensionStatus === 'pending'),
        extensionReason: s.extensionReason || null,
        extensionDays: s.extensionDays || null,
        dueDate: t.dueDate || null,
        menteeTimezone: tzByUser.get(t.menteeId) || 'UTC',
        // Prefer the per-mentee override so the mentor reviews exactly what the
        // mentee saw, and the max points reflect this assignment's points.
        title: t.titleOverride || t.roadmapTask?.title || 'Task',
        type: t.typeOverride || t.roadmapTask?.type || null,
        brief: t.descriptionOverride || t.roadmapTask?.description || null,
        deliverable: t.deliverableOverride || t.roadmapTask?.deliverable || null,
        criteria: (Array.isArray(t.acceptanceCriteriaOverride) && t.acceptanceCriteriaOverride.length)
          ? t.acceptanceCriteriaOverride : (t.roadmapTask?.acceptanceCriteria || []),
        maxPoints: taskStandardPoints(t),
        pointsBase: t.pointsBase ?? t.roadmapTask?.pointsBase ?? null,
        mentee: m ? {
          id: m.id,
          name: `${m.firstName} ${m.lastName}`.trim(),
          avatar: `${(m.firstName || '').charAt(0)}${(m.lastName || '').charAt(0)}`.toUpperCase(),
          profilePictureUrl: m.profilePictureUrl || null
        } : null
      };
    });
  }

  /**
   * Tasks this mentor sent back for changes that are STILL awaiting a resubmission.
   * When a mentor requests changes the AssignedTask moves to 'revision_needed';
   * the moment the mentee resubmits it flips back to 'submitted' (and re-appears in
   * the to-review queue), so filtering on status='revision_needed' is exactly the
   * "waiting on the mentee" set. We attach the most recent revision feedback so the
   * mentor can see what they asked for without opening the task.
   */
  async getMentorChangesRequestedQueue(mentorId) {
    const tasks = await models.AssignedTask.findAll({
      where: await this._reviewableTaskWhere(mentorId, { status: 'revision_needed' }),
      include: [
        { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title', 'type', 'difficulty'] },
        { model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] },
        {
          model: models.TaskFeedback,
          as: 'feedback',
          required: false,
          attributes: ['id', 'revisionNotes', 'feedbackText', 'decision', 'isApproved', 'createdAt'],
        },
      ],
      order: [['updatedAt', 'DESC']],
    });

    const { map: clanByMentee, clanNameById } = await this._clanByMentee(
      mentorId,
      [...new Set(tasks.map((t) => t.menteeId).filter(Boolean))]
    );

    return tasks.map((t) => {
      const m = t.mentee;
      // Latest "changes requested" feedback (newest first). isApproved=false covers
      // legacy rows written before the explicit decision field existed.
      const latestFb = (t.feedback || [])
        .filter((f) => f.decision === 'changes' || f.isApproved === false)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;
      return {
        taskId: t.id,
        clan: this._clanOfTask(t, clanByMentee, clanNameById),
        roadmapTaskId: t.roadmapTaskId || null,
        title: t.titleOverride || t.roadmapTask?.title || 'Task',
        type: t.typeOverride || t.roadmapTask?.type || null,
        revisionCount: t.revisionCount || 0,
        // 'rejected' vs 'changes' — both leave the task at 'revision_needed', so
        // the only signal of the mentor's intent is the latest feedback decision.
        decision: latestFb?.decision === 'rejected' ? 'rejected' : 'changes',
        revisionNotes: latestFb?.revisionNotes || null,
        feedbackText: latestFb?.feedbackText || null,
        // When we asked for changes (falls back to the task's last update).
        requestedAt: latestFb?.createdAt || t.updatedAt,
        dueDate: t.dueDate || null,
        isLate: t.isLate,
        mentee: m ? {
          id: m.id,
          name: `${m.firstName} ${m.lastName}`.trim(),
          avatar: `${(m.firstName || '').charAt(0)}${(m.lastName || '').charAt(0)}`.toUpperCase(),
          profilePictureUrl: m.profilePictureUrl || null,
        } : null,
      };
    });
  }

  /**
   * Tasks this mentor has APPROVED (status 'completed') — the "Reviewed" history,
   * newest first, with the points awarded + quality rating they gave. Lets a
   * mentor see what they've already signed off (and what they scored it).
   */
  async getMentorReviewedQueue(mentorId, limit = 500) {
    const tasks = await models.AssignedTask.findAll({
      where: await this._reviewableTaskWhere(mentorId, { status: 'completed' }),
      include: [
        { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title', 'type', 'difficulty'] },
        { model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] },
        {
          model: models.TaskFeedback,
          as: 'feedback',
          required: false,
          attributes: ['id', 'feedbackText', 'decision', 'rating', 'isApproved', 'createdAt'],
        },
      ],
      order: [['completedAt', 'DESC'], ['updatedAt', 'DESC']],
      limit,
    });

    const { map: clanByMentee, clanNameById } = await this._clanByMentee(
      mentorId,
      [...new Set(tasks.map((t) => t.menteeId).filter(Boolean))]
    );

    return tasks.map((t) => {
      const m = t.mentee;
      const latestFb = (t.feedback || [])
        .filter((f) => f.decision === 'approved' || f.decision === 'approved_notes' || f.isApproved === true)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;
      return {
        taskId: t.id,
        clan: this._clanOfTask(t, clanByMentee, clanNameById),
        roadmapTaskId: t.roadmapTaskId || null,
        title: t.titleOverride || t.roadmapTask?.title || 'Task',
        type: t.typeOverride || t.roadmapTask?.type || null,
        decision: latestFb?.decision === 'approved_notes' ? 'approved_notes' : 'approved',
        rating: t.finalRating ?? latestFb?.rating ?? null,
        pointsAwarded: t.pointsAwarded ?? 0,
        maxPoints: taskStandardPoints(t),
        feedbackText: latestFb?.feedbackText || null,
        reviewedAt: t.completedAt || latestFb?.createdAt || t.updatedAt,
        isLate: t.isLate,
        mentee: m ? {
          id: m.id,
          name: `${m.firstName} ${m.lastName}`.trim(),
          avatar: `${(m.firstName || '').charAt(0)}${(m.lastName || '').charAt(0)}`.toUpperCase(),
          profilePictureUrl: m.profilePictureUrl || null,
        } : null,
      };
    });
  }

  /**
   * Apply the SAME review decision to a set of submissions. Each goes through
   * the normal review path so points/notifications/stats all fire. Returns
   * per-submission results so the caller can report partial failure.
   */
  async bulkReview(mentorId, submissionIds = [], reviewData = {}) {
    const results = [];
    for (const submissionId of submissionIds) {
      try {
        await this.reviewSubmission(submissionId, mentorId, reviewData);
        results.push({ submissionId, ok: true });
      } catch (error) {
        results.push({ submissionId, ok: false, error: error.message });
      }
    }
    return results;
  }

  /**
   * Bulk-approve a set of submissions (used for on-time work). Delegates to
   * bulkReview with the standard approve payload.
   */
  async bulkApprove(mentorId, submissionIds = []) {
    return this.bulkReview(mentorId, submissionIds, {
      rating: 5,
      feedbackText: 'Approved.',
      isApproved: true,
      decision: 'approved'
    });
  }

  /**
   * AI-draft concise, constructive mentor feedback for a submitted task, using
   * the mentor's configured AI connection (feature: 'feedback'). The tone follows
   * `decision` (approved = affirming + a growth nudge; changes = clearly states
   * what to fix). When `count > 1` it's phrased for a GROUP (general, not "you").
   * Returns the text; bubbles the ValidationError (no AI key) so the client can
   * surface the "AI not configured" message.
   */
  async draftFeedback(mentorId, { taskTitle, brief, criteria, decision, count } = {}) {
    const n = Math.max(1, Number(count) || 1);
    const isApproved = decision === 'approved' || decision === 'approved_notes';
    const criteriaList = Array.isArray(criteria)
      ? criteria.map((c) => String(c).trim()).filter(Boolean)
      : [];

    const brief_ = [
      `Task: ${String(taskTitle || 'Submitted task').trim()}`,
      brief ? `What the task asked for: ${String(brief).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 800)}` : null,
      criteriaList.length ? `Acceptance criteria: ${criteriaList.slice(0, 12).join('; ')}` : null,
      `Decision: ${isApproved ? 'approving the work' : decision === 'rejected' ? 'rejecting the work' : 'requesting changes'}`,
      n > 1 ? `Audience: a GROUP of ${n} mentees who submitted this same task (write generally, do not address one person).` : 'Audience: the single mentee who submitted this task.',
    ].filter(Boolean).join('\n');

    const tone = isApproved
      ? 'The work is being approved. Be affirming and specific about what was done well, then add ONE concrete growth nudge for next time.'
      : decision === 'rejected'
        ? 'The work is being rejected. Be respectful but clear about why it does not meet the bar and what a passing submission would need.'
        : 'Changes are being requested. Clearly and concretely state what needs to be fixed before resubmission.';

    const audience = n > 1
      ? 'Write for the whole group in general terms (e.g. "the submissions", "this work"); never single anyone out.'
      : 'Write directly to the mentee.';

    const system =
      'You are an experienced mentor writing brief, constructive feedback on a submitted task. ' +
      'Write 2-4 sentences, warm but professional, specific and actionable. ' +
      'No headings, no bullet lists, no markdown, no preamble. Do not invent facts beyond the brief. ' +
      `${tone} ${audience}`;
    const prompt = `Here is the task context. Write the feedback.\n\n${brief_}`;

    const groqService = require('./groqService');
    return groqService.generateText({ system, prompt, feature: 'feedback', userId: mentorId, temperature: 0.6, maxTokens: 300 });
  }
}

module.exports = new SubmissionService();
