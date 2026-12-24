const express = require('express');
const router = express.Router();
const certificateController = require('../controllers/certificateController');
const { authenticate, authorize } = require('../middlewares/auth');
const { requirePermissionMinScope } = require('../middlewares/authz');
const { PERMISSIONS } = require('../config/permissions');
const upload = require('../middlewares/upload');

// Certificate administration requires program.manage (super_admin / program_admin),
// not broad admin-tier roles like read-only analyst or moderator.
const certAdmin = requirePermissionMinScope(PERMISSIONS.PROGRAM_MANAGE);

router.post(
  '/templates',
  authenticate,
  certAdmin,
  certificateController.createTemplate
);

router.get(
  '/templates',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.listTemplates
);

router.get(
  '/templates/:id',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.getTemplate
);

router.get(
  '/templates/:id/qualification',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.getQualification
);

// Why one mentee is getting the certificate they are getting. Readable by the
// mentee themselves, the mentors of their clan, and admins — the service scopes
// it; the role list here only says who may ask.
router.get(
  '/templates/:id/mentees/:menteeId/evidence',
  authenticate,
  authorize(['admin', 'mentor', 'mentee']),
  certificateController.getMenteeEvidence
);

router.put(
  '/templates/:id',
  authenticate,
  certAdmin,
  certificateController.updateTemplate
);

router.delete(
  '/templates/:id',
  authenticate,
  certAdmin,
  certificateController.deleteTemplate
);

router.post(
  '/instances',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.issueCertificates
);

router.get(
  '/instances/mentee/:menteeId',
  authenticate,
  authorize(['admin', 'mentor', 'mentee']),
  certificateController.listMenteeCertificates
);

router.get(
  '/instances/:id',
  authenticate,
  authorize(['admin', 'mentor', 'mentee']),
  certificateController.getCertificateInstance
);

router.post(
  '/upload',
  authenticate,
  certAdmin,
  upload.singleSafe('file'),
  certificateController.uploadAsset
);

router.post(
  '/templates/:id/send-to-mentors',
  authenticate,
  certAdmin,
  certificateController.sendToMentors
);

router.get(
  '/templates/:id/history',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.getTemplateHistory
);

router.delete(
  '/instances/:id',
  authenticate,
  certAdmin,
  certificateController.deleteCertificateInstance
);

router.post(
  '/instances/:id/resend',
  authenticate,
  certAdmin,
  certificateController.resendCertificateInstance
);

router.delete(
  '/templates/:id/instances',
  authenticate,
  certAdmin,
  certificateController.revokeAllTemplateCertificates
);

router.post(
  '/templates/:id/resend',
  authenticate,
  certAdmin,
  certificateController.resendAllTemplateCertificates
);

router.post(
  '/templates/:id/ai-evaluate',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.runAIEvaluation
);

router.get(
  '/templates/:id/ai-evaluate/status',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.getAIEvaluationStatus
);

// ── Mentor verification of AI-assigned tiers ────────────────────────────────
// Mentors sign off on their own clans; admins see and can act on everything.
// Scope is enforced in the service (clan-derived, never the base role).

router.get(
  '/templates/:id/verifications',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.listVerifications
);

router.post(
  '/templates/:id/verifications/bulk',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.verifyMany
);

router.post(
  '/templates/:id/verifications/:menteeId',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.verifyOne
);

// The admin's banner: who has signed off, who is outstanding, what is overdue.
router.get(
  '/templates/:id/verification-summary',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.verificationSummary
);

// Hand the grades to the clans that must sign them off, with a deadline.
router.post(
  '/templates/:id/send-to-clans',
  authenticate,
  certAdmin,
  certificateController.sendToClans
);

// Release a clan for issuing. Verified says the grades are right; approved
// says they may go out — and only the second lets a mentor press send.
router.post(
  '/templates/:id/clans/:clanId/approve',
  authenticate,
  certAdmin,
  certificateController.approveClan
);

router.delete(
  '/templates/:id/clans/:clanId/approve',
  authenticate,
  certAdmin,
  certificateController.revokeClanApproval
);

// Certificates that went out without a sign-off, and taking them back.
//
// Separate from `DELETE /templates/:id/instances`, which revokes EVERYTHING the
// template issued — no use when 215 of 410 were signed off correctly and only
// the rest have to go. Admin only: it is a real delete and the recipients are
// not notified.
router.get(
  '/templates/:id/unreviewed-issued',
  authenticate,
  certAdmin,
  certificateController.unreviewedIssued
);

router.delete(
  '/templates/:id/unreviewed-issued',
  authenticate,
  certAdmin,
  certificateController.revokeUnreviewed
);

// Asking a mentor to explain a grade, and their answer.
//
// The ask is admin-only; the answer is the mentor's, so it is authorised inside
// the service against the person the question was addressed to rather than by
// role here — a lead covering for someone who has left must still be able to
// close it.
router.get(
  '/templates/:id/questions',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.listQuestions
);

router.post(
  '/templates/:id/verifications/:menteeId/question',
  authenticate,
  certAdmin,
  certificateController.askMentor
);

router.post(
  '/questions/:questionId/answer',
  authenticate,
  authorize(['admin', 'mentor']),
  certificateController.answerQuestion
);

router.delete(
  '/questions/:questionId',
  authenticate,
  certAdmin,
  certificateController.withdrawQuestion
);

// A mentor asking to change a grade an admin has already approved, and the
// admin's decision on it. Approving applies the change as the admin's own.
router.post(
  '/templates/:id/verifications/:menteeId/change-request',
  authenticate,
  authorize(['mentor', 'admin']),
  certificateController.requestChange
);

router.post(
  '/questions/:questionId/resolve',
  authenticate,
  certAdmin,
  certificateController.resolveChangeRequest
);

// A mentor asking an admin for the certificate report for their clan.
router.post(
  '/templates/:id/report-request',
  authenticate,
  authorize(['mentor', 'admin']),
  certificateController.requestReport
);

// Chase one mentee's mentors, rather than every unfinished clan.
router.post(
  '/templates/:id/verifications/:menteeId/notify-mentor',
  authenticate,
  certAdmin,
  certificateController.notifyMentorsForMentee
);

// Re-open / re-notify the round, optionally moving the deadline.
router.post(
  '/templates/:id/verifications-remind',
  authenticate,
  certAdmin,
  certificateController.remindReviewers
);

module.exports = router;
