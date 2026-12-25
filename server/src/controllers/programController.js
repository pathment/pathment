const programService = require('../services/programService');
const programPictureService = require('../services/programPictureService');
const programLifecycleService = require('../services/programLifecycleService');
const authzService = require('../services/authzService');
const { successResponse, paginatedResponse } = require('../utils/responses');
const { catchAsync } = require('../middlewares/errorHandler');

class ProgramController {
  /**
   * Create a new program
   * @route POST /api/programs
   * @access Admin, Mentor
   */
  createProgram = catchAsync(async (req, res) => {
    const program = await programService.createProgram(req.body, req.user.id);

    res.status(201).json(successResponse(
      'Program created successfully',
      { program },
      201
    ));
  });

  /**
   * Get all programs with filters
   * @route GET /api/programs
   * @access Public (published), Admin/Creator (all)
   */
  getPrograms = catchAsync(async (req, res) => {
    const result = await programService.getPrograms(
      req.query,
      req.user?.id,
      // NOT `req.user.role` — that is the account's signup role, and somebody
      // who administers this workspace may well have signed up as a mentor.
      // Reading it here served them the anonymous view of their own
      // programmes: published-and-public only, which silently hid every
      // completed or private one and made the status filter look broken.
      req.user ? await req.loadWorkspaceRole() : null,
      // …and being AN admin is not the same as being an admin of everything.
      // null for an org-tier admin or an anonymous caller; a list of ids for
      // somebody whose admin role was granted at programme scope.
      req.user ? await authzService.adminProgramScope(req.user) : null,
    );

    res.status(200).json(paginatedResponse(
      'Programs retrieved successfully',
      result.programs,
      result.pagination
    ));
  });

  /**
   * Get program by ID
   * @route GET /api/programs/:id
   * @access Public (published), Admin/Creator (all)
   */
  getProgramById = catchAsync(async (req, res) => {
    const program = await programService.getProgramById(
      req.params.id,
      req.user?.id,
      req.user ? await req.loadWorkspaceRole() : null,
      req.user ? await authzService.adminProgramScope(req.user) : null,
    );

    const canEditPicture = req.user
      ? await programPictureService.canEdit(req.user, req.params.id)
      : false;

    res.status(200).json(successResponse(
      'Program retrieved successfully',
      { program: { ...program, canEditPicture } }
    ));
  });

  /** Runs before the upload, so a refused caller's file is never read. */
  authorizePicture = catchAsync(async (req, _res, next) => {
    await programPictureService.editableProgram(req.params.id, req.user);
    next();
  });

  /**
   * Add or replace the program's picture
   * @route POST /api/programs/:id/picture
   * @access Workspace admin, admin of this program
   */
  setPicture = catchAsync(async (req, res) => {
    const result = await programPictureService.setPicture(req.params.id, req.user, req.file);
    res.status(200).json(successResponse('Program picture saved', result));
  });

  /**
   * Remove the program's picture
   * @route DELETE /api/programs/:id/picture
   * @access Workspace admin, admin of this program
   */
  removePicture = catchAsync(async (req, res) => {
    const result = await programPictureService.removePicture(req.params.id, req.user);
    res.status(200).json(successResponse('Program picture removed', result));
  });

  /**
   * Update program
   * @route PUT /api/programs/:id
   * @access Admin, Creator
   */
  updateProgram = catchAsync(async (req, res) => {
    const program = await programService.updateProgram(
      req.params.id,
      req.body,
      req.user.id,
      (await req.loadWorkspaceRole())
    );

    res.status(200).json(successResponse(
      'Program updated successfully',
      { program }
    ));
  });

  /**
   * Delete program
   * @route DELETE /api/programs/:id
   * @access Admin, Creator
   */
  deleteProgram = catchAsync(async (req, res) => {
    const result = await programService.deleteProgram(
      req.params.id,
      req.user.id,
      (await req.loadWorkspaceRole())
    );

    res.status(200).json(successResponse(
      result.message
    ));
  });

  /**
   * Enroll in program
   * @route POST /api/programs/:id/enroll
   * @access Mentee
   */
  enrollInProgram = catchAsync(async (req, res) => {
    const enrollment = await programService.enrollMentee(
      req.params.id,
      req.user.id
    );

    res.status(201).json(successResponse(
      'Successfully enrolled in program',
      { enrollment },
      201
    ));
  });

  /**
   * Get program enrollments
   * @route GET /api/programs/:id/enrollments
   * @access Admin, Creator
   */
  getProgramEnrollments = catchAsync(async (req, res) => {
    const enrollments = await programService.getProgramEnrollments(
      req.params.id,
      req.user.id,
      (await req.loadWorkspaceRole())
    );

    res.status(200).json(successResponse(
      'Enrollments retrieved successfully',
      { enrollments }
    ));
  });

  /**
   * Clone program
   * @route POST /api/programs/:id/clone
   * @access Admin, Mentor
   */
  cloneProgram = catchAsync(async (req, res) => {
    await authzService.assertProgramInScope(req.user, req.params.id);
    const program = await programService.cloneProgram(
      req.params.id,
      req.user.id,
      req.body
    );

    res.status(201).json(successResponse(
      'Program cloned successfully',
      { program },
      201
    ));
  });

  /**
   * Get program statistics
   * @route GET /api/programs/:id/stats
   * @access Admin, Creator
   */
  getProgramStats = catchAsync(async (req, res) => {
    const stats = await programService.getProgramStats(
      req.params.id,
      req.user.id,
      (await req.loadWorkspaceRole())
    );

    res.status(200).json(successResponse(
      'Program statistics retrieved successfully',
      stats
    ));
  });

  /**
   * Preview formal program close (admin)
   * @route GET /api/programs/:id/completion
   * @access Admin
   */
  previewCompletion = catchAsync(async (req, res) => {
    const preview = await programLifecycleService.preview(req.params.id, req.user);
    res.status(200).json(successResponse('Program completion', preview));
  });

  /**
   * Formally close a program
   * @route POST /api/programs/:id/close
   * @access Admin
   */
  closeProgram = catchAsync(async (req, res) => {
    const program = await programLifecycleService.closeProgram(req.params.id, req.user, req.body || {});
    res.status(200).json(successResponse('Program closed', program));
  });

  /**
   * Reopen a formally closed program
   * @route POST /api/programs/:id/reopen
   * @access Admin
   */
  reopenProgram = catchAsync(async (req, res) => {
    const result = await programLifecycleService.reopenProgram(
      req.params.id,
      req.body.reason,
      req.user
    );
    res.status(200).json(successResponse('Program reopened', result));
  });

  /**
   * Final results after program close
   * @route GET /api/programs/:id/results
   * @access Admin, Mentor, Mentee (scoped in service)
   */
  getFinalResults = catchAsync(async (req, res) => {
    const results = await programLifecycleService.results(req.params.id, req.user);
    res.status(200).json(successResponse('Final results', results));
  });
}

module.exports = new ProgramController();
