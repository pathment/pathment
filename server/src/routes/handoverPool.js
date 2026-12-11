const express = require('express');
const router = express.Router();
const handoverPoolController = require('../controllers/handoverPoolController');
const clanMoveController = require('../controllers/clanMoveController');
const { authenticate, authorize } = require('../middlewares/auth');

/**
 * The handover pool — mentees offered from one clan to any other.
 *
 * Mentors and admins share these routes. Every one of them resolves what the
 * caller may see and do inside the service, from their own clans and programme
 * scope, so there is no separate admin surface to keep in step and a programme
 * admin is correct without a third code path.
 *
 * `mentee.transfer` is the permission throughout, checked per clan at the point
 * of use rather than by middleware here: a push is authorised against the clan
 * being pushed FROM and a claim against the clan being pulled INTO, and route
 * middleware cannot see either until the body is read.
 */
const mentorOrAdmin = [authenticate, authorize(['mentor', 'admin'])];

/*
 * Move clans: a whole clan's mentees, with their work, into another clan.
 * `clan.merge` is checked per programme in clanMoveService — whoever holds it
 * (a super admin, or anyone given the Clan mover role) may use these, whatever
 * their account type, so authentication is the only gate here. Declared before
 * `/:entryId` so "clan-moves" is never read as an entry id.
 */
router.get('/clan-moves/options', authenticate, clanMoveController.options);
router.post('/clan-moves/preview', authenticate, clanMoveController.preview);
router.get('/clan-moves', authenticate, clanMoveController.list);
router.post('/clan-moves', authenticate, clanMoveController.start);
router.get('/clan-moves/:moveId', authenticate, clanMoveController.get);

router.get('/', mentorOrAdmin, handoverPoolController.list);
router.get('/overview', mentorOrAdmin, handoverPoolController.overview);
router.get('/claimable-clans', mentorOrAdmin, handoverPoolController.claimableClans);
// Proposed clan per open offer (fewest active mentees, never an inactive clan).
router.get('/suggestions', mentorOrAdmin, handoverPoolController.suggestions);
router.get('/:entryId/profile', mentorOrAdmin, handoverPoolController.profile);

router.post('/push', mentorOrAdmin, handoverPoolController.push);
router.post('/push-clan', mentorOrAdmin, handoverPoolController.pushClan);
// A chosen set rather than a whole clan; items may span clans.
router.post('/push-many', mentorOrAdmin, handoverPoolController.pushMany);
// Apply a set of placements (the suggestions, accepted in one click).
router.post('/claim-many', mentorOrAdmin, handoverPoolController.claimMany);
router.post('/:entryId/claim', mentorOrAdmin, handoverPoolController.claim);
router.post('/:entryId/withdraw', mentorOrAdmin, handoverPoolController.withdraw);

module.exports = router;
