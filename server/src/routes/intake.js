const express = require('express');
const router = express.Router();
const intakeController = require('../controllers/intakeController');
const { authenticate } = require('../middlewares/auth');
const { requirePermission, requirePermissionMinScope } = require('../middlewares/authz');
const { catchAsync } = require('../middlewares/errorHandler');
const { PERMISSIONS } = require('../config/permissions');
const authzService = require('../services/authzService');
const { models } = require('../db');

// Intake (cohorts, applications, links) requires intake.manage; super_admin,
// intake_manager and program_admin hold it. Program-scoped admins may only act
// on cohorts, applications, and submissions belonging to their programs.
const scopeToProgram = catchAsync(async (req, _res, next) => {
  const path = req.path;
  if (req.method === 'POST' && path === '/cohorts' && req.body?.programId) {
    await authzService.assertProgramInScope(req.user, req.body.programId);
    return next();
  }
  const cohortMatch = path.match(/^\/cohorts\/([^/]+)/);
  if (cohortMatch) {
    const cohort = await models.Cohort.findByPk(cohortMatch[1], { attributes: ['programId'] });
    if (cohort?.programId) await authzService.assertProgramInScope(req.user, cohort.programId);
    return next();
  }
  const appMatch = path.match(/^\/applications\/([^/]+)/);
  if (appMatch) {
    const app = await models.Application.findByPk(appMatch[1], {
      attributes: ['cohortId'],
      include: [{ model: models.Cohort, as: 'cohort', attributes: ['programId'] }],
    });
    if (app?.cohort?.programId) await authzService.assertProgramInScope(req.user, app.cohort.programId);
    return next();
  }
  const subMatch = path.match(/^\/assessment-submissions\/([^/]+)/);
  if (subMatch) {
    const sub = await models.AssessmentSubmission.findByPk(subMatch[1], {
      attributes: ['applicationId'],
      include: [{
        model: models.Application,
        as: 'application',
        attributes: ['cohortId'],
        include: [{ model: models.Cohort, as: 'cohort', attributes: ['programId'] }],
      }],
    });
    if (sub?.application?.cohort?.programId) {
      await authzService.assertProgramInScope(req.user, sub.application.cohort.programId);
    }
    return next();
  }
  return next();
});

const adminOnly = [authenticate, requirePermissionMinScope(PERMISSIONS.INTAKE_MANAGE), scopeToProgram];

// ─── Cohorts ─────────────────────────────────────────────────────────────────
router.get('/cohorts', ...adminOnly, intakeController.listCohorts);
router.post('/cohorts', ...adminOnly, intakeController.createCohort);
router.get('/cohorts/:id', ...adminOnly, intakeController.getCohort);
router.patch('/cohorts/:id', ...adminOnly, intakeController.updateCohort);

// Public intake link management
router.post('/cohorts/:id/public-link', ...adminOnly, intakeController.enablePublicLink);
router.delete('/cohorts/:id/public-link', ...adminOnly, intakeController.disablePublicLink);
// Copy form + assessment config from another cohort
router.post('/cohorts/:id/clone-intake', ...adminOnly, intakeController.cloneIntake);
// Deleting one, for real. The preview is a separate read so nobody confirms a
// number they have not seen; `?force=true` goes past the "this is not test
// data" refusal, which is a decision the workspace's own admin is allowed to
// make and which the audit log records as forced.
router.get('/cohorts/:id/deletion-preview', ...adminOnly, intakeController.previewCohortDeletion);
router.delete('/cohorts/:id', ...adminOnly, intakeController.deleteCohort);
// Get-or-create this cohort's assessment (inline builder)
router.post('/cohorts/:id/assessment', ...adminOnly, intakeController.ensureCohortAssessment);
// The cohort's assessment pool (multiple, optionally per-level, randomly assigned)
router.get('/cohorts/:id/assessments', ...adminOnly, intakeController.getCohortAssessments);
router.put('/cohorts/:id/assessments', ...adminOnly, intakeController.setCohortAssessments);

// ─── Applications (scoped to a cohort) ─────────────────────────────────────────
router.get('/cohorts/:id/applications', ...adminOnly, intakeController.listApplications);
router.post('/cohorts/:id/applications', ...adminOnly, intakeController.createApplication);
router.post('/cohorts/:id/applications/import', ...adminOnly, intakeController.importApplications);

// ─── Application actions ───────────────────────────────────────────────────────
router.get('/applications/:id', ...adminOnly, intakeController.getApplication);
router.patch('/applications/:id', ...adminOnly, intakeController.updateApplication);
router.post('/applications/:id/accept', ...adminOnly, intakeController.acceptApplication);
// Assign accepted candidates to clans: preview the plan (no writes), then commit.
router.post('/cohorts/:id/assign/preview', ...adminOnly, intakeController.previewClanAssignment);
router.post('/cohorts/:id/assign/commit', ...adminOnly, intakeController.commitClanAssignment);
// Place already-accepted mentees who registered without a clan (pending_match).
router.post('/cohorts/:id/assign/unassigned/preview', ...adminOnly, intakeController.previewUnassignedAssignment);
router.post('/cohorts/:id/assign/unassigned/commit', ...adminOnly, intakeController.commitUnassignedAssignment);
router.post('/applications/:id/reject', ...adminOnly, intakeController.rejectApplication);
// Take an applicant out of the intake at any stage (pools, invite, programme undone; who/why kept).
router.get('/applications/:id/removal', ...adminOnly, intakeController.previewApplicationRemoval);
router.post('/applications/:id/remove', ...adminOnly, intakeController.removeApplication);
router.post('/assessment-submissions/:submissionId/grade', ...adminOnly, intakeController.gradeAssessmentSubmission);
router.delete('/assessment-submissions/:submissionId/snapshots', ...adminOnly, intakeController.deleteAssessmentSnapshots);
router.post('/assessment-submissions/:submissionId/ai-grade', ...adminOnly, intakeController.aiGradeSubmission);
router.post('/assessment-submissions/:submissionId/apply-ai', ...adminOnly, intakeController.applyAiScores);

// ─── AI scoring + CSV score round-trip ─────────────────────────────────────────
router.post('/cohorts/:id/ai-grade/plan', ...adminOnly, intakeController.getScoringPlan);

// ─── Level recommendation (evidence-based placement) ──────────────────────────
router.get('/cohorts/:id/level-rules', ...adminOnly, intakeController.getLevelRules);
router.put('/cohorts/:id/level-rules', ...adminOnly, intakeController.setLevelRules);
router.post('/cohorts/:id/recommend-levels', ...adminOnly, intakeController.recommendLevels);
router.put('/cohorts/:id/review-automation', ...adminOnly, intakeController.setReviewAutomation);
router.get('/cohorts/:id/pools', ...adminOnly, intakeController.listIntakePools);
router.put('/cohorts/:id/pools/:poolId', ...adminOnly, intakeController.setIntakePool);
router.post('/applications/:id/apply-level', ...adminOnly, intakeController.applyLevelRecommendation);
// A human settles the level. What placement and level-based work wait for.
router.post('/applications/:id/confirm-level', ...adminOnly, intakeController.confirmApplicationLevel);
router.post('/cohorts/:id/ai-grade', ...adminOnly, intakeController.aiGradeApplications);
router.get('/cohorts/:id/applications/export', ...adminOnly, intakeController.exportApplicationsCsv);
router.post('/cohorts/:id/applications/export', ...adminOnly, intakeController.exportApplicationsCsv);
router.post('/cohorts/:id/scores/import/preview', ...adminOnly, intakeController.previewScoreImport);
router.post('/cohorts/:id/scores/import/apply', ...adminOnly, intakeController.applyScoreImport);
router.post('/cohorts/:id/applications/bulk-accept', ...adminOnly, intakeController.bulkAcceptApplications);
router.post('/cohorts/:id/applications/bulk-reject', ...adminOnly, intakeController.bulkRejectApplications);
router.post('/cohorts/:id/applications/bulk-confirm-level', ...adminOnly, intakeController.bulkConfirmLevels);
// Email each chosen applicant the assessment for their level (with a fresh private link).
router.post('/cohorts/:id/applications/send-assessment', ...adminOnly, intakeController.sendAssessmentInvites);

module.exports = router;
