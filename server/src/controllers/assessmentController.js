const { catchAsync } = require('../middlewares/errorHandler');
const { successResponse } = require('../utils/responses');
const assessmentService = require('../services/assessmentService');

const listAssessments = catchAsync(async (req, res) => {
  const assessments = await assessmentService.listAssessments({ programId: req.query.programId, status: req.query.status });
  res.status(200).json(successResponse('Assessments retrieved', { assessments }));
});

const getAssessment = catchAsync(async (req, res) => {
  const assessment = await assessmentService.getAssessment(req.params.id);
  res.status(200).json(successResponse('Assessment retrieved', { assessment }));
});

const createAssessment = catchAsync(async (req, res) => {
  const assessment = await assessmentService.createAssessment(req.body, req.user.id);
  res.status(201).json(successResponse('Assessment created', { assessment }, 201));
});

const updateAssessment = catchAsync(async (req, res) => {
  const assessment = await assessmentService.updateAssessment(req.params.id, req.body);
  res.status(200).json(successResponse('Assessment updated', { assessment }));
});

const setQuestions = catchAsync(async (req, res) => {
  const assessment = await assessmentService.setQuestions(req.params.id, req.body?.questions || []);
  res.status(200).json(successResponse('Questions saved', { assessment }));
});

const deleteAssessment = catchAsync(async (req, res) => {
  const result = await assessmentService.deleteAssessment(req.params.id);
  res.status(200).json(successResponse('Assessment deleted', result));
});


// ── Reusable rubric snippets (org-wide library) ──────────────────────────────
const listSnippets = catchAsync(async (req, res) => {
  const snippets = await assessmentService.listSnippets();
  res.status(200).json(successResponse('Snippets retrieved', { snippets }));
});

const createSnippet = catchAsync(async (req, res) => {
  const snippet = await assessmentService.createSnippet(req.body || {}, req.user.id);
  res.status(201).json(successResponse('Snippet saved', { snippet }, 201));
});

const deleteSnippet = catchAsync(async (req, res) => {
  const result = await assessmentService.deleteSnippet(req.params.id);
  res.status(200).json(successResponse('Snippet deleted', result));
});

/** Switch the outside-Pathment preview link on/off, or replace it. */
const setPreviewShare = catchAsync(async (req, res) => {
  const share = await assessmentService.setPreviewShare(req.params.id, {
    enabled: req.body?.enabled,
    regenerate: req.body?.regenerate === true,
  });
  res.status(200).json(successResponse('Preview sharing updated', { share }));
});

module.exports = {
  listSnippets,
  createSnippet,
  deleteSnippet,
  listAssessments,
  getAssessment,
  createAssessment,
  updateAssessment,
  setQuestions,
  deleteAssessment,
  setPreviewShare
};
