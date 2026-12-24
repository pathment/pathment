const express = require('express');
const router = express.Router();
const clanController = require('../controllers/clanController');
const { authenticate, authorize } = require('../middlewares/auth');
const { requirePermission, requireAnyPermission, requireAddClanMember, requirePermissionMinScope, scope } = require('../middlewares/authz');
const { validateQuery, validateBody, validateParams } = require('../middlewares/validate');
const clanSchemas = require('../validations/clanValidation');
const { PERMISSIONS } = require('../config/permissions');

// Current user's clan memberships (any authenticated role).
router.get('/me/memberships', authenticate, clanController.myMemberships);

// Programs the current mentor runs (their clans + roster counts).
router.get('/mentor/programs', authenticate, authorize(['mentor', 'admin']), clanController.mentorPrograms);
// Must sit before '/:id' so 'mentor' is not swallowed as a clan id.
router.get('/mentor/programs/:programId', authenticate, authorize(['mentor', 'admin']), clanController.mentorProgramDetail);

// List clans (any authenticated user; filterable by program/status/search,
// paginated when page/limit are supplied — limit is hard-capped at 100).
router.get('/', authenticate, validateQuery(clanSchemas.listQuery), clanController.listClans);

// Org-wide clan-health snapshot + insights (analytics consumers).
router.get('/follow-ups', authenticate, requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW), validateQuery(clanSchemas.followUpQuery), clanController.clanFollowUps);
// Reading the queue is an analytics permission; messaging the people in it is
// not — sending to thirty mentees at once needs the permission that edits
// mentee records, not the one that views a chart.
router.post('/follow-ups/nudge', authenticate, requirePermissionMinScope(PERMISSIONS.MENTEE_MANAGE), clanController.nudgeFollowUps);
router.get('/health', authenticate, requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW), clanController.clanHealth);
router.get('/insights', authenticate, requirePermissionMinScope(PERMISSIONS.ANALYTICS_VIEW), clanController.clanInsights);

// Photo edits deliberately do not grant membership, program or permission changes.
const avatarService = require('../services/clanAvatarService');
const upload = require('../middlewares/upload');
const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');

/**
 * Standing clan mentee roster + activity (after formal program close)
 */
router.post(
  '/:id/standing-members',
  authenticate,
  validateParams(clanSchemas.idParams),
  validateBody(clanSchemas.standingMembersBody),
  clanController.addStandingMembers
);

router.get(
  '/:id/activity',
  authenticate,
  validateParams(clanSchemas.idParams),
  validateQuery(clanSchemas.standingActivityQuery),
  clanController.getStandingActivity
);

/**
 * What a mentee did before this clan, and the unfinished work a mentor may
 * choose to carry forward. Carrying forward creates NEW assignments here; the
 * originals stay in the completed programme untouched.
 */
router.get(
  '/:id/prior-record',
  authenticate,
  validateParams(clanSchemas.idParams),
  clanController.getStandingPriorRecord
);

router.get(
  '/:id/mentees/:menteeId/unfinished-prior-work',
  authenticate,
  clanController.getUnfinishedPriorWork
);

router.post(
  '/:id/mentees/:menteeId/carry-forward',
  authenticate,
  clanController.carryForwardWork
);

router.get(
  '/:id/mentees/:menteeId/continuation-preview',
  authenticate,
  validateParams(clanSchemas.continuationParams),
  clanController.getContinuationPreview
);

router.post(
  '/:id/mentees/:menteeId/continue-work',
  authenticate,
  validateParams(clanSchemas.continuationParams),
  validateBody(clanSchemas.continueWorkBody),
  clanController.continueWork
);

const canEditAvatar = catchAsync(async (req, res, next) => { await avatarService.editableClan(req.params.id, req.user); next(); });

// Crop → upload file → receive URL → save URL (add and change).
router.post(
  '/:id/avatar/upload',
  authenticate,
  validateParams(clanSchemas.idParams),
  canEditAvatar,
  upload.singleSafe('file'),
  catchAsync(async (req, res) => {
    res.status(201).json(
      successResponse('File uploaded', await avatarService.uploadAvatarFile(req.params.id, req.user, req.file), 201)
    );
  })
);
router.put(
  '/:id/avatar',
  authenticate,
  validateParams(clanSchemas.idParams),
  canEditAvatar,
  catchAsync(async (req, res) => {
    res.json(
      successResponse(
        'Clan photo updated',
        await avatarService.setAvatarUrl(req.params.id, req.user, req.body?.avatarUrl)
      )
    );
  })
);
router.delete('/:id/avatar', authenticate, validateParams(clanSchemas.idParams), canEditAvatar, catchAsync(async (req, res) => {
  res.json(successResponse('Clan photo removed', await avatarService.removeAvatar(req.params.id, req.user)));
}));

// Clan detail.
router.get('/:id', authenticate, validateParams(clanSchemas.idParams), clanController.getClan);

// Create a clan - needs clan.create (super_admin, people_admin, or program_admin
// of the target program).
router.post('/', authenticate, requirePermission(PERMISSIONS.CLAN_CREATE, (req) => ({ programId: req.body.programId })), clanController.createClan);

// Update / manage members - needs clan.manage_members ON THIS CLAN. That's held
// by admins and the clan's LEAD MENTOR (not co-mentors). Co-mentors may add
// mentees when they hold mentee.add (see requireAddClanMember below).
router.patch('/:id', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.updateClan);
// Deleting a clan: whoever may create clans in its programme may delete one.
router.get('/:id/deletion-preview', authenticate, validateParams(clanSchemas.idParams), requirePermission(PERMISSIONS.CLAN_CREATE, scope.clan('id')), clanController.previewClanDeletion);
router.delete('/:id', authenticate, validateParams(clanSchemas.idParams), requirePermission(PERMISSIONS.CLAN_CREATE, scope.clan('id')), clanController.deleteClan);
router.post('/:id/members', authenticate, requireAddClanMember(scope.clan('id')), clanController.addMember);
router.delete('/:id/members/:userId', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.removeMember);

// Clan-scoped capabilities for the current mentor (before /:userId routes).
router.get('/:id/members/me/access', authenticate, clanController.getMyClanAccess);

// Fine-tune one co-mentor's permissions (lead mentor of THIS clan, or an admin).
router.get('/:id/members/:userId/permissions', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.getMemberPermissions);
router.patch('/:id/members/:userId/permissions', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.setMemberPermissions);

// Reassign a mentee to a different clan (cross-clan admin action).
router.post('/reassign', authenticate, requirePermissionMinScope(PERMISSIONS.CLAN_MANAGE_MEMBERS, 'program'), clanController.reassignClan);

// Bulk public-join access (must be before /:id routes).
router.post(
  '/public-join/bulk-access',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.CLAN_MANAGE_MEMBERS, 'program'),
  validateBody(clanSchemas.bulkPublicJoinAccess),
  clanController.bulkSetPublicJoinAccess
);

// Lead mentor: pull in unassigned mentees, or invite a new one straight into the clan.
router.get('/:id/available', authenticate, requireAnyPermission([PERMISSIONS.CLAN_MANAGE_MEMBERS, PERMISSIONS.MENTEE_ADD], scope.clan('id')), clanController.availableMembers);
router.post('/:id/invite', authenticate, requireAnyPermission([PERMISSIONS.CLAN_MANAGE_MEMBERS, PERMISSIONS.MENTEE_ADD], scope.clan('id')), clanController.inviteToClan);

// The invites into this clan, and the two things left to do to one. Guarded on
// the same pair as sending one: whoever may invite into a clan may see what
// they invited. Listing invites otherwise lives behind invite.create, which a
// lead mentor does not hold, so an invite went out and nothing could be learned
// about it afterwards.
router.get('/:id/invites', authenticate, requireAnyPermission([PERMISSIONS.CLAN_MANAGE_MEMBERS, PERMISSIONS.MENTEE_ADD], scope.clan('id')), clanController.listClanInvites);
router.post('/:id/invites/:inviteId/resend', authenticate, requireAnyPermission([PERMISSIONS.CLAN_MANAGE_MEMBERS, PERMISSIONS.MENTEE_ADD], scope.clan('id')), clanController.resendClanInvite);
router.post('/:id/invites/:inviteId/revoke', authenticate, requireAnyPermission([PERMISSIONS.CLAN_MANAGE_MEMBERS, PERMISSIONS.MENTEE_ADD], scope.clan('id')), clanController.revokeClanInvite);

// ── Public clan joining link (admin access + lead link + join requests) ─────
// Service layer enforces: admin-only for access; current Lead Mentor for link /
// approve/reject. Route-level gates keep anonymous callers out.
router.get(
  '/:id/public-join',
  authenticate,
  validateParams(clanSchemas.idParams),
  clanController.getPublicJoinState
);
router.patch(
  '/:id/public-join/access',
  authenticate,
  requirePermissionMinScope(PERMISSIONS.CLAN_MANAGE_MEMBERS, 'program'),
  validateParams(clanSchemas.idParams),
  validateBody(clanSchemas.publicJoinAccess),
  clanController.setPublicJoinAccess
);
router.post(
  '/:id/public-join/link',
  authenticate,
  validateParams(clanSchemas.idParams),
  validateBody(clanSchemas.publicJoinLinkBody),
  clanController.generatePublicJoinLink
);
router.delete(
  '/:id/public-join/link',
  authenticate,
  validateParams(clanSchemas.idParams),
  clanController.disablePublicJoinLink
);
router.post(
  '/:id/public-join/regenerate',
  authenticate,
  validateParams(clanSchemas.idParams),
  validateBody(clanSchemas.publicJoinLinkBody),
  clanController.regeneratePublicJoinLink
);
router.get(
  '/:id/join-requests',
  authenticate,
  validateParams(clanSchemas.idParams),
  validateQuery(clanSchemas.joinRequestQuery),
  clanController.listJoinRequests
);
router.post(
  '/:id/join-requests/:requestId/approve',
  authenticate,
  validateParams(clanSchemas.joinRequestParams),
  clanController.approveJoinRequest
);
router.post(
  '/:id/join-requests/:requestId/reject',
  authenticate,
  validateParams(clanSchemas.joinRequestParams),
  validateBody(clanSchemas.rejectJoinRequest),
  clanController.rejectJoinRequest
);

// Candidates for co-mentor / core-team (anyone active, not already in the clan).
router.get('/:id/candidates', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.candidates);

// Delegate / revoke custom clan-scoped permissions within this clan (lead mentor or admin).
router.post('/:id/grants', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.grantClanRole);
router.delete('/:id/grants/:assignmentId', authenticate, requirePermission(PERMISSIONS.CLAN_MANAGE_MEMBERS, scope.clan('id')), clanController.revokeClanRole);

// ─── A selection round (Clan.kind = 'pool') ───────────────────────────────────
//
// A round is a clan, so its roster, its work, its review and its chat are the
// clan's own endpoints above. Only what is particular to SELECTING people is
// here: the terms of the round, the work set per level, the ranking, the
// shortlist and placement out of it.
//
// Every one of these is checked at the clan's PROGRAMME with the pool.*
// permission it needs, exactly as /api/pools does — a reviewer for one
// programme cannot read another programme's round.
const poolClan = require('../controllers/poolClanController');

const POOL_ANY = [
  PERMISSIONS.POOL_MANAGE, PERMISSIONS.POOL_MEMBERS, PERMISSIONS.POOL_ASSIGN,
  PERMISSIONS.POOL_REVIEW, PERMISSIONS.POOL_SELECT,
];
const atRound = scope.clan('id');
const onRound = (permission) => requirePermission(permission, atRound);
const readRound = requireAnyPermission(POOL_ANY, atRound);

router.get('/:id/selection', authenticate, readRound, poolClan.getRound);
router.get('/:id/selection/members', authenticate, readRound, poolClan.roster);
// Accepted through the intake and not signed up yet: who, and sending their
// invitation again. Inviting candidates is pool.members, as on /api/pools.
router.get('/:id/selection/awaiting-sign-up', authenticate, readRound, poolClan.awaitingSignUp);
router.post('/:id/selection/awaiting-sign-up/resend', authenticate, onRound(PERMISSIONS.POOL_MEMBERS),
  validateBody(clanSchemas.resendSignUp), poolClan.resendSignUp);
router.put('/:id/selection/intake', authenticate, onRound(PERMISSIONS.POOL_MANAGE), poolClan.attachIntake);
router.get('/:id/selection/settings', authenticate, readRound, poolClan.getSettings);
router.put('/:id/selection/settings', authenticate, onRound(PERMISSIONS.POOL_MANAGE), poolClan.setSettings);
router.put('/:id/selection/level-rules', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.setLevelRules);
// A round makes its own work: type a piece, say which level, and everybody at
// that level gets it. Without this the only way to give a round anything was
// to go and author a roadmap elsewhere first.
router.post('/:id/selection/work', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.addWork);
// Steps of an existing roadmap, set for a level and given to everybody at it.
router.post('/:id/selection/work/steps', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.addLevelSteps);
// A handout to the people standing here now, as opposed to what a LEVEL does.
router.post('/:id/selection/work/assign', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.assignWork);
router.delete('/:id/selection/work/step/:stepId', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.removeWork);
router.put('/:id/selection/members/:userId/level', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.setMemberLevel);

router.get('/:id/selection/members/:userId/work', authenticate, readRound, poolClan.candidateWork);
router.post('/:id/selection/members/:userId/work', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.giveWork);
router.delete('/:id/selection/work/:taskId', authenticate, onRound(PERMISSIONS.POOL_ASSIGN), poolClan.takeWorkBack);
router.get('/:id/selection/extensions', authenticate, readRound, poolClan.openExtensions);
router.post('/:id/selection/extensions/:submissionId', authenticate, onRound(PERMISSIONS.POOL_REVIEW), poolClan.answerExtension);
// Everybody at once. Moving twenty deadlines one candidate at a time is the
// reason this exists.
router.post('/:id/selection/extend-all', authenticate, onRound(PERMISSIONS.POOL_REVIEW), poolClan.extendEveryone);
/*
 * Reviewing a round's work, from the round.
 *
 * A round is a clan and its work also reaches the ordinary review queue of
 * anybody who mentors it — but the two live rounds carry no mentors at all,
 * so that queue is empty for everybody and an admin had nowhere to review.
 * Behind POOL_REVIEW, which admins and a round's mentors both hold.
 */
router.get('/:id/selection/review-queue', authenticate, onRound(PERMISSIONS.POOL_REVIEW), poolClan.reviewQueue);
// Deciding one is NOT here: it goes through the ordinary
// `/submissions/:id/review`, the same endpoint the mentor review screen posts
// to, which `canActOnTask` already authorises for an admin and for the
// round's mentors. A second reviewing path is how two screens drift apart.
router.get('/:id/selection/review/:submissionId', authenticate, onRound(PERMISSIONS.POOL_REVIEW), poolClan.reviewSubmission);
router.post('/:id/selection/review/:submissionId', authenticate, onRound(PERMISSIONS.POOL_REVIEW), poolClan.review);
router.get('/:id/selection/mentors', authenticate, readRound, poolClan.mentors);
// Deleting the round itself. Behind POOL_MANAGE, previewed first, and
// refused when its candidates were placed unless explicitly forced.
router.get('/:id/selection/deletion-preview', authenticate, onRound(PERMISSIONS.POOL_MANAGE), poolClan.previewDeletion);
router.delete('/:id/selection', authenticate, onRound(PERMISSIONS.POOL_MANAGE), poolClan.deleteRound);

router.get('/:id/selection/scores', authenticate, readRound, poolClan.scores);
router.get('/:id/selection/shortlists', authenticate, readRound, poolClan.listShortlists);
router.post('/:id/selection/shortlists', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.generateShortlist);
router.get('/:id/selection/shortlists/:shortlistId', authenticate, readRound, poolClan.getShortlist);
router.post('/:id/selection/shortlists/:shortlistId/confirm', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.confirmShortlist);
router.post('/:id/selection/members/:memberId/decision', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.setDecision);
// The plain path: tick candidates and decide, then move them into a clan.
router.post('/:id/selection/decide', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.decide);
router.post('/:id/selection/move', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.moveToClan);

// Where this round can send people: the programmes the caller may place into,
// and one programme's clans.
router.get('/:id/selection/destinations', authenticate, readRound, poolClan.destinations);
router.get('/:id/selection/placement/preview', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.placementPreview);
// The same, for a chosen set of candidates (selected or not) — the move drawer's suggestion.
router.post('/:id/selection/placement/preview', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.placementPreview);
router.put('/:id/selection/placement/targets', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.setPlacementTargets);
router.post('/:id/selection/placement/run', authenticate, onRound(PERMISSIONS.POOL_SELECT), poolClan.runPlacement);

module.exports = router;
