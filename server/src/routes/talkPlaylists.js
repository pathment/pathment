const express = require('express');
const router = express.Router();
const c = require('../controllers/talkPlaylistsController');
const { authenticate } = require('../middlewares/auth');
const { requirePermissionAnyScope } = require('../middlewares/authz');
const { PERMISSIONS } = require('../config/permissions');

// Same rule as the talks themselves: everyone reads, whoever holds
// library.manage (mentors and admins) adds. The service limits changes to the
// person who made the playlist, or an admin.
const canContribute = requirePermissionAnyScope(PERMISSIONS.LIBRARY_MANAGE);

router.get('/', authenticate, c.list);
router.get('/safestream', authenticate, canContribute, c.searchSafestream);
router.get('/import-preview', authenticate, canContribute, c.preview);
// The old names of the two import routes, from when only YouTube could be read.
router.get('/youtube-preview', authenticate, canContribute, c.preview);
router.get('/:id', authenticate, c.getOne);
router.post('/', authenticate, canContribute, c.create);
router.post('/import', authenticate, canContribute, c.importPlaylist);
router.post('/youtube', authenticate, canContribute, c.importPlaylist);
router.patch('/:id', authenticate, canContribute, c.update);
router.post('/:id/talks', authenticate, canContribute, c.addTalk);
router.post('/:id/sync', authenticate, canContribute, c.sync);
router.delete('/:id', authenticate, canContribute, c.remove);

module.exports = router;
