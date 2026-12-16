const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');
const playlists = require('../services/talkPlaylistsService');

const list = catchAsync(async (req, res) => {
  const { search, categoryId } = req.query;
  res.status(200).json(successResponse('Playlists retrieved', { playlists: await playlists.list({ search, categoryId }, req.user) }));
});

const getOne = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Playlist retrieved', { playlist: await playlists.get(req.params.id, req.user) }));
});

const preview = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('YouTube playlist read', { preview: await playlists.preview(req.query.url) }));
});

const create = catchAsync(async (req, res) => {
  res.status(201).json(successResponse('Playlist added', { playlist: await playlists.create(req.body, req.user) }, 201));
});

const importYoutube = catchAsync(async (req, res) => {
  res.status(201).json(successResponse('Playlist added', { playlist: await playlists.importYoutube(req.body, req.user) }, 201));
});

const update = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Playlist updated', { playlist: await playlists.update(req.params.id, req.body, req.user) }));
});

const addTalk = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Talk saved to playlist', { playlist: await playlists.addTalk(req.params.id, req.body.talkId, req.user) }));
});

const sync = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Playlist updated from YouTube', await playlists.syncYoutube(req.params.id, req.user)));
});

const remove = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Playlist removed', await playlists.remove(req.params.id, req.user)));
});

module.exports = { list, getOne, preview, create, importYoutube, update, addTalk, sync, remove };
