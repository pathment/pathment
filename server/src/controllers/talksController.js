const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');
const talksService = require('../services/talksService');
const talkWatchService = require('../services/talkWatchService');

const list = catchAsync(async (req, res) => {
  const { search, categoryId, limit, offset } = req.query;
  const { items, pagination } = await talksService.list({ search, categoryId, limit, offset }, req.user);
  res.status(200).json(successResponse('Talks retrieved', { talks: items, pagination }));
});

const getOne = catchAsync(async (req, res) => {
  const talk = await talksService.get(req.params.id, req.user);
  res.status(200).json(successResponse('Talk retrieved', { talk }));
});

const resolveUrl = catchAsync(async (req, res) => {
  const result = await talksService.resolveUrl(req.query.url);
  res.status(200).json(successResponse('Video URL resolved', result));
});

const searchSafestream = catchAsync(async (req, res) => {
  const videos = await talksService.searchSafestream(req.query.search, req.user);
  res.status(200).json(successResponse('SafeStream videos retrieved', { videos }));
});

const create = catchAsync(async (req, res) => {
  const talk = await talksService.create(req.body, req.user);
  res.status(201).json(successResponse('Talk added', { talk }, 201));
});

const update = catchAsync(async (req, res) => {
  const talk = await talksService.update(req.params.id, req.body, req.user);
  res.status(200).json(successResponse('Talk updated', { talk }));
});

const remove = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Talk removed', await talksService.remove(req.params.id, req.user)));
});

const addReview = catchAsync(async (req, res) => {
  const result = await talksService.addReview(req.params.id, req.body, req.user);
  res.status(200).json(successResponse('Review recorded', result));
});

const watch = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Watching saved', await talkWatchService.record(req.user, req.params.id, req.body)));
});

const getReviews = catchAsync(async (req, res) => {
  const reviews = await talksService.getReviews(req.params.id);
  res.status(200).json(successResponse('Reviews retrieved', { reviews }));
});

const listCategories = catchAsync(async (req, res) => {
  const categories = await talksService.listCategories();
  res.status(200).json(successResponse('Categories retrieved', { categories }));
});

const createCategory = catchAsync(async (req, res) => {
  const category = await talksService.createCategory(req.body, req.user);
  res.status(201).json(successResponse('Category added', { category }, 201));
});

const updateCategory = catchAsync(async (req, res) => {
  const category = await talksService.updateCategory(req.params.id, req.body);
  res.status(200).json(successResponse('Category updated', { category }));
});

const removeCategory = catchAsync(async (req, res) => {
  res.status(200).json(successResponse('Category removed', await talksService.removeCategory(req.params.id)));
});

module.exports = {
  list,
  getOne,
  resolveUrl,
  searchSafestream,
  create,
  update,
  remove,
  addReview,
  watch,
  getReviews,
  listCategories,
  createCategory,
  updateCategory,
  removeCategory
};
