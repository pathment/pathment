const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const promotionController = require('../controllers/promotionController');
const reviewLockController = require('../controllers/reviewLockController');
const reviewRecordsController = require('../controllers/reviewRecordsController');
const adminMeetingController = require('../controllers/adminMeetingController');
const { validateBody, validateQuery, validateParams } = require('../middlewares/validate');
const absence = require('../controllers/absenceCreditController');
const absenceSchema = require('../validations/absenceCreditValidation');
const { adminSchemas } = require('../validations/adminValidation');
const { authenticate, authorize } = require('../middlewares/auth');
const { requirePermission, requirePermissionMinScope } = require('../middlewares/authz');
const { PERMISSIONS } = require('../config/permissions');

/**
 * All admin routes require authentication and admin role
 */

// Get dashboard statistics
router.get(
  '/dashboard/stats',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getDashboardStats
);

// Create new admin (requires access.manage to prevent privilege escalation from user.manage)
router.post(
  '/create',
  authenticate,
  requirePermission(PERMISSIONS.ACCESS_MANAGE),
  validateBody(adminSchemas.createAdmin),
  adminController.createAdmin
);

// Create registration invite (invite.create - super_admin, intake_manager, program_admin)
router.post(
  '/invites',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.INVITE_CREATE),
  validateBody(adminSchemas.createInvite),
  adminController.createRegistrationInvite
);

// Bulk create registration invites
router.post(
  '/invites/bulk',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.INVITE_CREATE),
  validateBody(adminSchemas.bulkInvite),
  adminController.bulkRegistrationInvites
);

// List registration invites
router.get(
  '/invites',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.INVITE_CREATE),
  validateQuery(adminSchemas.inviteListQuery),
  adminController.listRegistrationInvites
);

// Revoke registration invite
router.post(
  '/invites/:id/revoke',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.INVITE_CREATE),
  adminController.revokeRegistrationInvite
);

// Resend a registration invite (reissues with the same email/role/placement)
router.post(
  '/invites/:id/resend',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.INVITE_CREATE),
  validateBody(adminSchemas.resendInvite),
  adminController.resendRegistrationInvite
);

// Update admin permissions
router.put(
  '/:id/permissions',
  authenticate,
  requirePermission(PERMISSIONS.ACCESS_MANAGE),
  validateBody(adminSchemas.updatePermissions),
  adminController.updatePermissions
);

// Storage/retention moved to the platform console (/api/platform/storage):
// the report covers the whole database, not one workspace.

// Recalculate mentor mentee counts (utility endpoint)
router.post(
  '/recalculate-mentor-counts',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  adminController.recalculateMentorCounts
);

// Delete a user (mentee or mentor)
router.delete(
  '/users/:id',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.deleteUser
);

// Edit a user (name / email / base role) — admin user management.
router.patch(
  '/users/:id',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.updateUser
);

// Set a user's password directly (admin support action).
router.post(
  '/users/:id/password',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.setUserPassword
);

// Send a user a password-reset link.
router.post(
  '/users/:id/send-reset',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.sendUserPasswordReset
);

// Disable / reset a user's 2FA (locked-out support).
router.post(
  '/users/:id/disable-2fa',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.disableUserTwoFactor
);

// Suspend a user
router.put(
  '/users/:id/suspend',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.suspendUser
);

// Unsuspend a user
router.put(
  '/users/:id/unsuspend',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.unsuspendUser
);

// Update a user's platform capabilities (multi-role views)
router.patch(
  '/users/:id/capabilities',
  authenticate,
  requirePermission(PERMISSIONS.USER_MANAGE),
  adminController.updateUserCapabilities
);

// ── Co-mentor promotions (admin review of mentor nominations) ────────────────
// The mentor nominates / marks "awaiting admin" on /mentor/promotions; the admin
// reviews, promotes, or declines here. Gated by mentee.manage at programme
// scope or above, so a program_admin runs the nominations of THEIR programmes
// (the service narrows every read and write to them) and a clan mentor cannot.
router.get(
  '/promotions',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program'),
  promotionController.list
);
router.patch(
  '/promotions/:id',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program'),
  promotionController.advance
);
router.post(
  '/promotions/:id/promote',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program'),
  promotionController.promote
);
router.post(
  '/promotions/:id/decline',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program'),
  promotionController.decline
);

// ── Cohort-review records (admin reporting) ──────────────────────────────────
// Read-only rollups over review sessions/entries, filterable by clan / mentor /
// date. Gated by analytics.view.
router.get(
  '/review-records',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW),
  reviewRecordsController.list
);
router.get(
  '/review-records/:id',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW),
  reviewRecordsController.detail
);

// ── Absence credits and fines ────────────────────────────────────────────────
// Reading is analytics; moving money needs mentee.manage; the limits are the
// workspace's own (system.settings, checked in the service).
const absenceRead = [authenticate, requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW)];
const absenceManage = [authenticate, requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE, 'program')];
const absencePerson = '/absence-credits/clans/:clanId/people/:menteeId';
router.get('/absence-credits', absenceRead, validateQuery(absenceSchema.period), absence.adminView);
router.get('/absence-credits/activity', absenceRead, validateQuery(absenceSchema.activity), absence.adminActivity);
router.get('/absence-credits/limits', absenceRead, absence.adminLimits);
router.put('/absence-credits/limits', authenticate, validateBody(absenceSchema.limits), absence.saveLimits);
router.get(absencePerson, absenceRead, validateParams(absenceSchema.clanPersonParams), absence.adminPerson);
router.post(`${absencePerson}/settle`, absenceManage, validateParams(absenceSchema.clanPersonParams), validateBody(absenceSchema.settle), absence.adminSettle);
router.post(`${absencePerson}/waive`, absenceManage, validateParams(absenceSchema.clanPersonParams), validateBody(absenceSchema.waive), absence.adminWaive);
router.get(`${absencePerson}/payments/:paymentId/proof`, absenceManage, validateParams(absenceSchema.adminPaymentParams), absence.adminPaymentProof);
router.post(`${absencePerson}/payments/:paymentId/confirm`, absenceManage, validateParams(absenceSchema.adminPaymentParams), absence.adminConfirmPayment);
router.post(`${absencePerson}/payments/:paymentId/reject`, absenceManage, validateParams(absenceSchema.adminPaymentParams), validateBody(absenceSchema.rejectPayment), absence.adminRejectPayment);
router.post(`${absencePerson}/settlements/:settlementId/undo`, absenceManage, validateParams(absenceSchema.undoParams), absence.adminUndo);

// ── Admin-hosted live meetings ───────────────────────────────────────────────
// Schedule/host org broadcasts with audience control (mentors / clan / both).
// Reading stays on analytics.view; mutating/hosting requires cohort.manage.
router.post(
  '/meetings',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.COHORT_MANAGE),
  adminMeetingController.create
);
router.get(
  '/meetings',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW),
  adminMeetingController.list
);
router.post(
  '/meetings/:id/start',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.COHORT_MANAGE),
  adminMeetingController.start
);
router.post(
  '/meetings/:id/end',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.COHORT_MANAGE),
  adminMeetingController.end
);
router.delete(
  '/meetings/:id',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.COHORT_MANAGE),
  adminMeetingController.cancel
);

// ── Cohort-review deletion lock (admin) ──────────────────────────────────────
// Org-wide lock on deleting/reopening cohort review sessions + the unlock
// request/grant pipeline. Gated by system.settings.
router.get(
  '/review-lock',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.overview
);
router.patch(
  '/review-lock',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.setLock
);
router.get(
  '/review-lock/requests',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.listRequests
);
router.post(
  '/review-lock/requests/:id/respond',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.respondToRequest
);
router.get(
  '/review-lock/grants',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.listGrants
);
router.delete(
  '/review-lock/grants/:id',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.revokeGrant
);
router.get(
  '/review-lock/logs',
  authenticate,
  requirePermission(PERMISSIONS.SYSTEM_SETTINGS),
  reviewLockController.logs
);

module.exports = router;
