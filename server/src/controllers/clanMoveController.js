const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');
const clanMoves = require('../services/clanMoveService');

/**
 * Move clans — the handover pool's "move these clans' mentees into that clan".
 * Every check (`clan.merge` at the clans' programme) is in clanMoveService.
 */

/** GET /api/handover-pool/clan-moves/options?programId= */
const options = catchAsync(async (req, res) => {
  const result = await clanMoves.options(req.user, { programId: req.query.programId || null });
  res.status(200).json(successResponse('Clans you can move', result));
});

/** POST /api/handover-pool/clan-moves/preview  { fromClanIds, toClanId? } */
const preview = catchAsync(async (req, res) => {
  const result = await clanMoves.preview(req.user, {
    fromClanIds: req.body?.fromClanIds, toClanId: req.body?.toClanId || null,
  });
  res.status(200).json(successResponse('What this move would do', result));
});

/** POST /api/handover-pool/clan-moves  { fromClanIds, toClanId | newClan, menteeIds?, withMentors? } */
const start = catchAsync(async (req, res) => {
  const move = await clanMoves.start(req.user, {
    fromClanIds: req.body?.fromClanIds,
    toClanId: req.body?.toClanId || null,
    newClan: req.body?.newClan || null,
    menteeIds: req.body?.menteeIds || null,
    withMentors: req.body?.withMentors !== false,
    message: req.body?.message || null,
  });
  res.status(202).json(successResponse('Move started', move));
});

/** GET /api/handover-pool/clan-moves */
const list = catchAsync(async (req, res) => {
  const moves = await clanMoves.list(req.user, { limit: req.query.limit });
  res.status(200).json(successResponse('Recent clan moves', { moves }));
});

/** GET /api/handover-pool/clan-moves/:moveId */
const get = catchAsync(async (req, res) => {
  const move = await clanMoves.get(req.user, req.params.moveId);
  res.status(200).json(successResponse('Clan move', move));
});

module.exports = { options, preview, start, list, get };
