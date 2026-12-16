const express = require('express');
const router = express.Router();
const cohortController = require('../controllers/cohortController');
const menteeRecordController = require('../controllers/menteeRecordController');
const cohortReviewController = require('../controllers/cohortReviewController');
const reviewMeetingController = require('../controllers/reviewMeetingController');
const reviewScheduleController = require('../controllers/reviewScheduleController');
const reviewLockController = require('../controllers/reviewLockController');
const linearRoadmapController = require('../controllers/linearRoadmapController');
const promotionController = require('../controllers/promotionController');
const feedbackController = require('../controllers/feedbackController');
const mentorshipPauseController = require('../controllers/mentorshipPauseController');
const menteeTransferController = require('../controllers/menteeTransferController');
const taskProgressController = require('../controllers/taskProgressController');
const { authenticate, authorize } = require('../middlewares/auth');
const { requirePermission, requirePermissionAnyScope, requirePermissionMinScope } = require('../middlewares/authz');
const { PERMISSIONS } = require('../config/permissions');

const absence = require('../controllers/absenceCreditController');
const absenceSchema = require('../validations/absenceCreditValidation');
const { validateBody, validateParams, validateQuery } = require('../middlewares/validate');

const mentorOnly = [authenticate, authorize(['mentor', 'admin'])];

/**
 * Mentor-area routes - scoped to the logged-in mentor (distinct from the
 * admin-facing /mentors directory listing).
 */

// The mentor's cohort for the Cockpit.
router.get('/cohort', authenticate, authorize(['mentor', 'admin']), cohortController.getCohort);
// Period-scoped cohort throughput (week / month window).
router.get('/cohort/activity', authenticate, authorize(['mentor', 'admin']), cohortController.getCohortActivity);
// AI-drafted narrative summary of the cohort (uses the mentor's AI connection).
router.post('/cohort/report-summary', authenticate, authorize(['mentor', 'admin']), cohortController.getCohortReportSummary);

// Paused mentees + win-back: list paused, list "suggested to pause", and
// pause/resume/dismiss. Paused mentees stay in the clan but drop out of reports.
router.get('/paused', mentorOnly, mentorshipPauseController.listPaused);
router.get('/pause-suggestions', mentorOnly, mentorshipPauseController.listSuggestions);
// Run an inactivity check now (preview, or autoPause=true to pause the flagged).
// Admin can scope to one clanId or sweep every clan they oversee.
router.post('/inactivity-check', mentorOnly, mentorshipPauseController.runInactivityCheck);
router.post('/pause-suggestions/:menteeId/dismiss', mentorOnly, mentorshipPauseController.dismissSuggestion);
router.get('/mentees/:menteeId/pause-state', mentorOnly, mentorshipPauseController.menteeState);
router.post('/mentees/:menteeId/pause', mentorOnly, mentorshipPauseController.pause);
router.post('/mentees/:menteeId/resume', mentorOnly, mentorshipPauseController.resume);

// Mentee transfers — a mentor asks another clan to take one of their mentees;
// that clan's lead (or a co-mentor who still holds mentee.transfer) decides.
// `/transfers/config` and the collection routes are declared before `/:id` so
// they aren't captured as an id. The service enforces the clan-scoped
// permission and the release gate, so these need only the mentor guard.
router.get('/transfers/config', mentorOnly, menteeTransferController.config);
router.get('/transfers/targets', mentorOnly, menteeTransferController.targets);
router.get('/transfers/incoming', mentorOnly, menteeTransferController.incoming);
router.get('/transfers/outgoing', mentorOnly, menteeTransferController.outgoing);
router.post('/transfers', mentorOnly, menteeTransferController.create);
router.post('/transfers/:id/respond', mentorOnly, menteeTransferController.respond);
router.post('/transfers/:id/cancel', mentorOnly, menteeTransferController.cancel);

// A mentee's day-by-day progress on one task, read only. Gated on canViewMentee
// inside the service, the same check the rest of the mentor surface uses.
router.get('/tasks/:id/progress', mentorOnly, taskProgressController.forMentor);

// Rich profile bundle for a single mentee.
router.get('/mentee/:id', authenticate, authorize(['mentor', 'admin']), cohortController.getMenteeProfile);

/**
 * The mentee's record across EVERY clan in the org, and their open work
 * elsewhere. Deliberately not clan-scoped — see menteeRecordController.
 */
// Reports for several mentees, and mailing them outward. Both are gated on
// mentee.view, which a co-mentor holds by default and can have revoked - the
// same permission that decides whether they can read the progress at all.
router.post('/reports/batch', authenticate, requirePermissionAnyScope(PERMISSIONS.MENTEE_VIEW), cohortController.getMenteeReports);
router.post('/reports/send', authenticate, requirePermissionAnyScope(PERMISSIONS.MENTEE_VIEW), cohortController.sendMenteeReports);

// A period report for one mentee. Same audience as the profile it is a view
// of; the per-mentee authorisation happens in the controller.
router.get('/mentee/:id/report', authenticate, authorize(['mentor', 'admin']), cohortController.getMenteeReport);
router.get('/mentee/:id/record', authenticate, authorize(['mentor', 'admin']), menteeRecordController.getRecord);
router.get('/mentee/:id/open-work-elsewhere', authenticate, authorize(['mentor', 'admin']), menteeRecordController.getOpenWorkElsewhere);

// Working-style (personality) + insight logging for a mentee.
router.patch('/mentee/:id/personality', mentorOnly, cohortController.updatePersonality);
router.post('/mentee/:id/insights', mentorOnly, cohortController.addInsight);
router.post('/mentee/:id/notes', mentorOnly, cohortController.logMeetingNote);
router.post('/mentee/:id/attendance', mentorOnly, cohortController.setAttendance);
router.get('/mentee/:id/attendance/history', mentorOnly, cohortController.getMenteeAttendanceHistory);
router.get('/review/attendance', authenticate, authorize(['mentor', 'admin']), cohortController.getReviewAttendance);

// Absence credits and fines for one clan (docs/features/absence-credits.md). The
// clan comes from `clanId`, and the controller checks the caller mentors it.
router.get('/absence-credits', mentorOnly, validateQuery(absenceSchema.clan), absence.mentorView);
router.post('/absence-credits/enable', mentorOnly, validateBody(absenceSchema.clan), absence.enable);
router.post('/absence-credits/disable', mentorOnly, validateBody(absenceSchema.clan), absence.disable);
router.put('/absence-credits/settings', mentorOnly, validateBody(absenceSchema.settings), absence.updateSettings);
router.get('/absence-credits/earlier', mentorOnly, validateQuery(absenceSchema.earlier), absence.previewEarlier);
router.post('/absence-credits/earlier', mentorOnly, validateBody(absenceSchema.addEarlier), absence.addEarlier);
router.get('/absence-credits/people/:menteeId', mentorOnly, validateParams(absenceSchema.menteeParams), validateQuery(absenceSchema.clan), absence.mentorPerson);
router.post('/absence-credits/people/:menteeId/settle', mentorOnly, validateParams(absenceSchema.menteeParams), validateBody(absenceSchema.settle), absence.mentorSettle);
router.post('/absence-credits/people/:menteeId/waive', mentorOnly, validateParams(absenceSchema.menteeParams), validateBody(absenceSchema.waive), absence.mentorWaive);
router.put('/absence-credits/payment-details', mentorOnly, validateBody(absenceSchema.paymentDetails), absence.savePaymentDetails);
router.get('/absence-credits/payments/:id/proof', mentorOnly, validateParams(absenceSchema.idParams), validateQuery(absenceSchema.clan), absence.paymentProof);
router.post('/absence-credits/payments/:id/confirm', mentorOnly, validateParams(absenceSchema.idParams), validateBody(absenceSchema.clan), absence.confirmPayment);
router.post('/absence-credits/payments/:id/reject', mentorOnly, validateParams(absenceSchema.idParams), validateBody(absenceSchema.rejectPayment), absence.rejectPayment);
router.post('/absence-credits/leave/:id/decide', mentorOnly, validateParams(absenceSchema.idParams), validateBody(absenceSchema.decideLeave), absence.decideLeave);

// Dated, saved, editable cohort-review sessions (full history). `today` and the
// bare collection are declared before `:id` so they aren't captured as an id.
router.get('/review/sessions/today', mentorOnly, cohortReviewController.today);
router.get('/review/sessions', mentorOnly, cohortReviewController.list);
router.post('/review/sessions', mentorOnly, cohortReviewController.create);
router.get('/review/sessions/:id', mentorOnly, cohortReviewController.get);
router.patch('/review/sessions/:id', mentorOnly, cohortReviewController.update);
router.put('/review/sessions/:id/entries/:menteeId', mentorOnly, cohortReviewController.setEntry);
router.post('/review/sessions/:id/finish', mentorOnly, cohortReviewController.finish);
router.post('/review/sessions/:id/reopen', mentorOnly, cohortReviewController.reopen);
router.delete('/review/sessions/:id', mentorOnly, cohortReviewController.remove);
// Live video (Jitsi) for a review — host controls (mentor is the source of truth).
router.get('/review/schedules', mentorOnly, reviewScheduleController.list);
router.post('/review/schedules', mentorOnly, reviewScheduleController.create);
router.delete('/review/schedules/:id', mentorOnly, reviewScheduleController.remove);
router.get('/review/meeting-config', mentorOnly, reviewMeetingController.config);
router.post('/review/sessions/:id/meeting/start', mentorOnly, reviewMeetingController.start);
router.post('/review/sessions/:id/meeting/end', mentorOnly, reviewMeetingController.end);
router.get('/review/sessions/:id/meeting', mentorOnly, reviewMeetingController.hostView);
router.put('/review/sessions/:id/meeting/attendance-tracking', mentorOnly, reviewMeetingController.setAttendanceTracking);
router.put('/review/sessions/:id/meeting/polls', mentorOnly, reviewMeetingController.setPolls);
router.put('/review/sessions/:id/meeting/present/:menteeId', mentorOnly, reviewMeetingController.markPresent);
router.post('/review/sessions/:id/meeting/talk-time', mentorOnly, reviewMeetingController.recordTalk);
router.get('/review/sessions/:id/meeting/contribution', mentorOnly, reviewMeetingController.proposeContribution);
router.post('/review/sessions/:id/meeting/contribution', mentorOnly, reviewMeetingController.finalizeContribution);
// Cohort-review deletion lock (mentor-side): see the org lock state + ask an
// admin for temporary delete access.
router.get('/review/lock-state', mentorOnly, reviewLockController.lockState);
router.post('/review/unlock-request', mentorOnly, reviewLockController.requestUnlock);
router.post('/mentee/:id/collaborators', mentorOnly, cohortController.addCollaborator);
router.delete('/mentee/:id/collaborators/:collaboratorId', mentorOnly, cohortController.removeCollaborator);

// Approvals queue + bulk approve.
router.get('/approvals', authenticate, authorize(['mentor', 'admin']), cohortController.getApprovals);
router.get('/approvals/count', authenticate, authorize(['mentor', 'admin']), cohortController.getApprovalsCount);
router.get('/approvals/changes-requested', authenticate, authorize(['mentor', 'admin']), cohortController.getChangesRequested);
router.get('/approvals/reviewed', authenticate, authorize(['mentor', 'admin']), cohortController.getReviewed);
router.post('/approvals/bulk', authenticate, authorize(['mentor', 'admin']), cohortController.bulkApprove);
router.post('/approvals/bulk-review', authenticate, authorize(['mentor', 'admin']), cohortController.bulkReview);

// Nudge a mentee.
router.post('/nudge', authenticate, authorize(['mentor', 'admin']), cohortController.nudge);

// Linear roadmaps (author / import / assign).
router.get('/roadmaps', mentorOnly, linearRoadmapController.list);
router.post('/roadmaps', mentorOnly, linearRoadmapController.create);
router.post('/roadmaps/import', mentorOnly, linearRoadmapController.importOrg);
router.get('/roadmaps/:id', mentorOnly, linearRoadmapController.getOne);
router.patch('/roadmaps/:id', mentorOnly, linearRoadmapController.updateMeta);
router.post('/roadmaps/:id/steps', mentorOnly, linearRoadmapController.addStep);
router.put('/roadmaps/:id/steps', mentorOnly, linearRoadmapController.replaceSteps);
router.delete('/roadmaps/:id/steps/:stepId', mentorOnly, linearRoadmapController.removeStep);
router.get('/roadmaps/:id/assignees', mentorOnly, linearRoadmapController.assignees);
router.get('/roadmaps/:id/mentee/:menteeId/steps', mentorOnly, linearRoadmapController.menteeStepStatus);
router.post('/roadmaps/:id/assign', mentorOnly, linearRoadmapController.assign);
// Roadmap chaining: define what comes next (reusable), + manually advance a mentee.
router.post('/roadmaps/advance', mentorOnly, linearRoadmapController.advance);
router.get('/roadmaps/:id/links', mentorOnly, linearRoadmapController.getLinks);
router.put('/roadmaps/:id/links', mentorOnly, linearRoadmapController.setLinks);

// Mentor feedback (Phase 2): AI-drafted feedback + saved snippets.
router.post('/feedback/draft', mentorOnly, feedbackController.draftFeedback);
router.get('/feedback-snippets', mentorOnly, feedbackController.listSnippets);
router.post('/feedback-snippets', mentorOnly, feedbackController.createSnippet);
router.delete('/feedback-snippets/:id', mentorOnly, feedbackController.removeSnippet);

// Promotions (mentee → co-mentor). Final promote is admin-gated.
router.get('/promotions', mentorOnly, promotionController.list);
router.post('/promotions', mentorOnly, promotionController.nominate);
router.patch('/promotions/:id', mentorOnly, promotionController.advance);
router.post('/promotions/:id/draft', mentorOnly, promotionController.draft);
router.post('/promotions/:id/promote', authenticate, requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program'), promotionController.promote);

module.exports = router;
