const { programMentorCounts } = require('./programMentorCounts');
const { sequelize, models } = require('../db');
const { Op } = require('sequelize');
const { 
  NotFoundError, 
  ConflictError, 
  ForbiddenError,
  ValidationError 
} = require('../utils/errors/errorTypes');
const notificationOrchestrator = require('./notificationOrchestrator');
const organizationService = require('./organizationService');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const authz = require('./authzService');
const { PERMISSIONS } = require('../config/permissions');

// Helper function for audit logging (non-blocking)
// Shared audit writer: records IP + user-agent from the request context automatically.
const { createAuditLog } = require('../utils/auditContext');

class ProgramService {
  /**
   * Create a new program
   */
  async createProgram(programData, createdBy) {
    const organizationId = await organizationService.currentId();
    const {
      name,
      description,
      type,
      totalDurationWeeks,
      estimatedHoursPerWeek,
      startDate,
      endDate,
      maxEnrollments,
      tags,
      learningOutcomes,
      prerequisites,
      targetAudience,
      isTemplate,
      status,
      visibility
    } = programData;

    // Validate dates
    if (status === 'completed') throw new ValidationError('Create the program first, then use the formal close action');
    if (startDate && endDate && new Date(startDate) >= new Date(endDate)) {
      throw new ValidationError('End date must be after start date');
    }

    const program = await sequelize.transaction(async (transaction) => {
      await organizationService.assertLimit(organizationId, 'programs', null, { transaction });
      return models.Program.create({
        organizationId,
        createdBy,
        name,
        description,
        type,
        status: status || 'draft',
        // Private by default - programs are invite-driven, never publicly browsed.
        visibility: visibility === 'public' ? 'public' : 'private',
        totalDurationWeeks,
        estimatedHoursPerWeek,
        startDate,
        endDate,
        maxEnrollments,
        tags: tags || [],
        learningOutcomes: learningOutcomes || [],
        prerequisites,
        targetAudience,
        isTemplate: isTemplate || false,
        publishedAt: status === 'published' ? new Date() : null
      }, { transaction });
    });

    // Create audit log
    await createAuditLog({
      userId: createdBy,
      action: 'PROGRAM_CREATED',
      entityType: 'Program',
      entityId: program.id,
      newValues: {
        name: program.name,
        type: program.type,
        status: program.status
      }
    });

    // Only public programs are broadcast to mentees - private programs are
    // invite-driven and never browsed, so no "new program available" blast.
    if (program.status === 'published' && program.visibility === 'public') {
      const mentees = await models.User.findAll({
        where: { role: 'mentee', status: 'active' },
        attributes: ['id'],
        limit: 5000
      });

      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.PROGRAM_UPDATED,
        recipients: mentees.map((m) => ({ userId: m.id })),
        payload: {
          title: 'New program available',
          message: `"${program.name}" is now available for enrollment.`,
          actionUrl: `/programs/${program.id}`,
          actionLabel: 'Browse Programs',
          relatedEntityType: 'program',
          relatedEntityId: program.id,
          emailSubject: 'Pathment: New program available'
        },
        dedupe: {
          relatedEntityType: 'program_created',
          relatedEntityId: program.id
        }
      });
    }

    return program;
  }

  /**
   * Get all programs with filters
   */
  /**
   * @param {string[]|null} programScope  null = unrestricted (an org-tier
   *   admin); an array = the only programme ids this admin may see. An empty
   *   array means they administer no programme and must list none.
   */
  async getPrograms(filters = {}, userId = null, userRole = null, programScope = null) {
    const {
      status,
      type,
      tags,
      search,
      createdBy,
      isTemplate,
      page = 1,
      limit = 10,
      sortBy = 'createdAt',
      sortOrder = 'DESC'
    } = filters;

    const where = {};

    /**
     * An admin of SOME programmes is still an admin.
     *
     * `userRole` is 'admin' only for an org-wide super admin — `loadWorkspaceRole`
     * says so explicitly, and it is right to: a programme role must not become
     * workspace administration. But this test then treated a programme admin as
     * a member of the public and served them the published-and-public view, so
     * somebody granted a DRAFT programme could not see the one programme they
     * had been given. Which is what happened: a program_admin on a draft
     * fellowship opened Programs to an empty list, and then could not create a
     * clan in it either, because the clan form's programme picker reads this.
     *
     * A non-empty scope means admin rights over exactly those ids, and the
     * `where.id` filter below is what keeps it to those.
     */
    const scopedAdmin = Array.isArray(programScope) && programScope.length > 0;

    // Filter by status - admins and creators can see all, others only public+published.
    // Privacy is enforced here at the API: a non-admin/non-creator can never list
    // a private program, regardless of any query params they send.
    if (userRole === 'admin' || scopedAdmin || (createdBy && createdBy === userId)) {
      if (status) where.status = status;
    } else {
      where.status = 'published';
      where.visibility = 'public';
    }

    /**
     * An admin bound to one programme sees one programme.
     *
     * The status rule above asks "is this an admin", which is the wrong
     * question once admin rights can be granted at programme scope: somebody
     * given Fellowship 2026 and nothing else passed it and was handed the
     * whole catalogue, every other programme's name, dates and private drafts
     * included. The scope the role was granted at has to narrow the rows too,
     * not just unlock them.
     *
     * Applied last and intersected with any `programScope` already implied, so
     * it can only ever remove rows.
     */
    if (Array.isArray(programScope)) {
      where.id = { [Op.in]: programScope };
    }

    if (type) where.type = type;
    if (isTemplate !== undefined) where.isTemplate = isTemplate;
    if (createdBy) where.createdBy = createdBy;

    // Tag filtering
    if (tags && tags.length > 0) {
      where.tags = {
        [Op.contains]: Array.isArray(tags) ? tags : [tags]
      };
    }

    // Search by name or description
    if (search) {
      where[Op.or] = [
        { name: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } }
      ];
    }

    const offset = (page - 1) * limit;

    const { count, rows } = await models.Program.findAndCountAll({
      where,
      include: [
        {
          model: models.User,
          as: 'creator',
          attributes: ['id', 'firstName', 'lastName', 'email']
        }
      ],
      limit,
      offset,
      order: [[sortBy, sortOrder]],
      distinct: true
    });

    const mentorCounts = await programMentorCounts(rows.map(program => program.id));
    // Aggregate enrollment counts in SQL instead of materializing every enrollee.
    const enrollmentStats = rows.length ? await sequelize.query(`
      SELECT program_id, COUNT(*)::integer AS count,
        ROUND(AVG(CASE WHEN status IN ('matched','active','in_progress','program_completed')
          THEN overall_progress_percentage END)) AS completion
      FROM enrollments WHERE organization_id=:organizationId AND program_id IN (:ids) GROUP BY program_id`, {
      replacements: { ids: rows.map(program => program.id), organizationId: require('../utils/workspaceExecution').requireWorkspaceId() }, type: require('sequelize').QueryTypes.SELECT,
    }) : [];
    const statsByProgram = new Map(enrollmentStats.map(row => [row.program_id, row]));
    const programsWithCompletion = rows.map(program => {
      const stats = statsByProgram.get(program.id);
      return { ...program.toJSON(), completion: Number(stats?.completion) || 0,
        _count: { enrollments: Number(stats?.count) || 0, mentors: mentorCounts.get(program.id) || 0 } };
    });

    return {
      programs: programsWithCompletion,
      pagination: {
        totalItems: count,
        total: count,
        page: parseInt(page),
        limit: parseInt(limit),
        totalPages: Math.ceil(count / limit)
      }
    };
  }

  /**
   * Get program by ID
   */
  async getProgramById(programId, userId = null, userRole = null, programScope = null) {
    const program = await models.Program.findByPk(programId, {
      include: [
        {
          model: models.User,
          as: 'creator',
          attributes: ['id', 'firstName', 'lastName', 'email']
        },
        {
          model: models.Enrollment,
          as: 'enrollments',
          attributes: ['id', 'menteeId', 'status', 'enrolledAt'],
          required: false
        }
      ]
    });

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    /**
     * Visibility check. Admins and the creator always see it. Everyone else
     * may view it only if it's public+published OR they have a real relationship
     * to it (mentee enrolled / mentor leading or co-mentoring a clan in it, or a
     * legacy active 1:1 match). Private programs never leak via direct id.
     *
     * "Admin" here means an admin OF THIS PROGRAMME. Hiding a programme from
     * somebody's list and then serving it whole on a guessed id would be no
     * privacy at all, so a programme-scoped admin outside their scope drops
     * through to the ordinary relationship checks below like anybody else.
     */
    const outOfScope = Array.isArray(programScope) && !programScope.includes(program.id);
    // …and an admin of THIS programme sees it whatever its status, which is
    // the whole point of granting somebody a draft one to set up.
    const scopedAdminHere = Array.isArray(programScope) && programScope.includes(program.id);
    const isPrivileged = (userRole === 'admin' && !outOfScope)
      || scopedAdminHere
      || program.createdBy === userId;
    if (!isPrivileged) {
      let allowed = program.status === 'published' && program.visibility === 'public';

      if (!allowed && userId && userRole === 'mentee') {
        const isEnrolled = await models.Enrollment.count({
          where: { menteeId: userId, programId: program.id }
        });
        allowed = isEnrolled > 0;
      }

      if (!allowed && userId && userRole === 'mentor') {
        const [clanAssigned, matchAssigned] = await Promise.all([
          models.ClanMembership.count({
            where: { userId, role: ['lead_mentor', 'co_mentor'], status: 'active' },
            include: [{
              model: models.Clan,
              as: 'clan',
              where: { programId: program.id },
              attributes: [],
              required: true
            }]
          }),
          models.MentorMenteeMatch.count({
            where: { mentorId: userId, status: 'active' },
            include: [{
              model: models.Enrollment,
              as: 'enrollment',
              where: { programId: program.id },
              attributes: [],
              required: true
            }]
          })
        ]);
        allowed = clanAssigned > 0 || matchAssigned > 0;
      }

      if (!allowed) {
        throw new ForbiddenError('You do not have permission to view this program');
      }
    }

    // Count unique mentors and compute average completion in parallel
    const [mentorCount, completionResult] = await Promise.all([
      programMentorCounts([program.id]).then(counts => counts.get(program.id) || 0),
      models.Enrollment.findOne({
        where: {
          programId: program.id,
          status: { [Op.in]: ['matched', 'active', 'in_progress', 'program_completed'] }
        },
        attributes: [
          [sequelize.fn('AVG', sequelize.col('overall_progress_percentage')), 'avgProgress']
        ],
        raw: true
      })
    ]);

    const completion = Math.round(parseFloat(completionResult?.avgProgress) || 0);

    // Add completion and counts
    const programJSON = program.toJSON();
    // Unauthenticated visitors should not see internal enrollment rosters or creator email.
    if (!userId) {
      delete programJSON.enrollments;
      if (programJSON.creator) delete programJSON.creator.email;
    }
    return {
      ...programJSON,
      completion,
      _count: {
        enrollments: program.enrollments?.length || 0,
        mentors: mentorCount
      }
    };
  }

  /**
   * Update program
   */
  async updateProgram(programId, updateData, userId, userRole) {
    const program = await models.Program.findByPk(programId);

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    // Workspace admins and the creator may change anything. This program's own
    // admins may change its details; whether it is live and who can see it stay
    // with the first two.
    if (userRole !== 'admin' && program.createdBy !== userId) {
      if (!(await authz.canInProgram({ id: userId }, PERMISSIONS.PROGRAM_MANAGE, programId))) {
        throw new ForbiddenError('You do not have permission to update this program');
      }
      const changed = ['status', 'visibility'].some((k) => updateData[k] !== undefined && updateData[k] !== program[k]);
      if (changed) {
        throw new ForbiddenError('Only workspace admins and the program’s creator can change its status or visibility');
      }
    }

    // Validate dates if provided
    const startDate = updateData.startDate || program.startDate;
    const endDate = updateData.endDate || program.endDate;
    if (startDate && endDate && new Date(startDate) >= new Date(endDate)) {
      throw new ValidationError('End date must be after start date');
    }

    // Handle status change to published
    if (updateData.status === 'published' && program.status !== 'published') {
      updateData.publishedAt = new Date();
    }

    // Handle status change to archived
    if (updateData.status === 'archived' && program.status !== 'archived') {
      updateData.archivedAt = new Date();
    }

    const oldValues = { ...program.toJSON() };
    // The picture has its own, narrower rule: programPictureService.
    const { pictureUrl: _ignored, ...changes } = updateData;
    await program.update(changes);

    // Create audit log
    await createAuditLog({
      userId,
      action: 'PROGRAM_UPDATED',
      entityType: 'Program',
      entityId: program.id,
      oldValues: {
        name: oldValues.name,
        status: oldValues.status,
        type: oldValues.type
      },
      newValues: {
        name: program.name,
        status: program.status,
        type: program.type
      }
    });
    if (program.status === 'published') {
      const enrollments = await models.Enrollment.findAll({
        where: {
          programId: program.id,
          status: 'active'
        },
        attributes: ['menteeId'],
        limit: 5000
      });

      if (enrollments.length > 0) {
        await notificationOrchestrator.dispatch({
          eventKey: NOTIFICATION_EVENTS.PROGRAM_UPDATED,
          recipients: enrollments.map((e) => ({ userId: e.menteeId })),
          payload: {
            title: 'Program updated',
            message: `"${program.name}" has been updated.`,
            actionUrl: `/mentee/dashboard`,
            actionLabel: 'View Program',
            relatedEntityType: 'program',
            relatedEntityId: program.id,
            emailSubject: 'Pathment: Program update'
          }
        });
      }
    }
    return program;
  }

  /**
   * Delete program (soft delete)
   */
  async deleteProgram(programId, userId, userRole) {
    const program = await models.Program.findByPk(programId);

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    // Check permissions - only creator or admin can delete
    if (userRole !== 'admin' && program.createdBy !== userId) {
      throw new ForbiddenError('You do not have permission to delete this program');
    }

    // Check if program has active enrollments
    const activeEnrollments = await models.Enrollment.count({
      where: {
        programId,
        status: { [Op.in]: ['active', 'matched', 'pending_match'] }
      }
    });

    if (activeEnrollments > 0) {
      throw new ConflictError(
        `Cannot delete program with ${activeEnrollments} active enrollments. Archive it instead.`
      );
    }

    await program.destroy();

    // Create audit log
    await createAuditLog({
      userId,
      action: 'PROGRAM_DELETED',
      entityType: 'Program',
      entityId: program.id,
      oldValues: {
        name: program.name,
        status: program.status
      }
    });

    return { message: 'Program deleted successfully' };
  }

  /**
   * Enroll mentee in program
   */
  async enrollMentee(programId, menteeId) {
    const program = await models.Program.findByPk(programId);

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    // Check if program is published and publicly open for self-enrollment
    if (program.status !== 'published') {
      throw new ValidationError('Cannot enroll in unpublished program');
    }
    if (program.visibility !== 'public') {
      throw new ForbiddenError('This program is private and requires an invitation to enroll');
    }

    // Check if program has reached max enrollments
    if (program.maxEnrollments && program.currentEnrollments >= program.maxEnrollments) {
      throw new ConflictError('Program has reached maximum enrollment capacity');
    }

    // Check if mentee already enrolled
    const existingEnrollment = await models.Enrollment.findOne({
      where: { menteeId, programId }
    });

    if (existingEnrollment) {
      throw new ConflictError('Already enrolled in this program');
    }

    // Check if user has mentee profile
    const menteeProfile = await models.MenteeProfile.findOne({
      where: { userId: menteeId }
    });

    if (!menteeProfile) {
      throw new ValidationError('User must have a mentee profile to enroll');
    }

    // Create enrollment
    const enrollment = await models.Enrollment.create({
      menteeId,
      programId,
      status: 'pending_match',
      enrolledAt: new Date(),
      expectedCompletionDate: program.endDate
    });

    // Create audit log
    await createAuditLog({
      userId: menteeId,
      action: 'PROGRAM_ENROLLED',
      entityType: 'Enrollment',
      entityId: enrollment.id,
      newValues: {
        programId,
        status: 'pending_match'
      }
    });

    return enrollment;
  }

  /**
   * Get program enrollments (admin/creator only)
   */
  async getProgramEnrollments(programId, userId, userRole) {
    const program = await models.Program.findByPk(programId);

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    // Check permissions
    if (userRole !== 'admin' && program.createdBy !== userId) {
      throw new ForbiddenError('You do not have permission to view program enrollments');
    }

    const enrollments = await models.Enrollment.findAll({
      where: { programId },
      include: [
        {
          model: models.User,
          as: 'mentee',
          attributes: ['id', 'firstName', 'lastName', 'email'],
          include: [
            {
              model: models.MenteeProfile,
              as: 'menteeProfile',
              attributes: ['currentLevel', 'totalPoints']
            }
          ]
        }
      ],
      order: [['enrolledAt', 'DESC']]
    });

    return enrollments;
  }

  /**
   * Clone program (create from template)
   */
  async cloneProgram(programId, userId, customizations = {}) {
    if (customizations.status === 'completed') throw new ValidationError('Use program close to finalize results');
    const sourceProgram = await models.Program.findByPk(programId);

    if (!sourceProgram) {
      throw new NotFoundError('Source program not found');
    }

    // A clone is a programme. `createProgram` counts against the plan's cap
    // and this did not, so a workspace on its last Starter slot could fill the
    // catalogue by pressing Duplicate.
    await organizationService.assertLimit(sourceProgram.organizationId, 'programs');

    // Create cloned program
    const clonedData = {
      ...sourceProgram.toJSON(),
      id: undefined,
      createdBy: userId,
      clonedFrom: programId,
      name: customizations.name || `${sourceProgram.name} (Copy)`,
      status: 'draft',
      currentEnrollments: 0,
      rating: 0,
      totalReviews: 0,
      publishedAt: null,
      archivedAt: null,
      closedAt: null,
      createdAt: undefined,
      updatedAt: undefined,
      ...customizations,
      closedAt: null,
      // Each picture file belongs to one program, so replacing or removing one
      // can never take it away from a copy.
      pictureUrl: null
    };

    const clonedProgram = await models.Program.create(clonedData);

    // Create audit log
    await createAuditLog({
      userId,
      action: 'PROGRAM_CLONED',
      entityType: 'Program',
      entityId: clonedProgram.id,
      newValues: {
        name: clonedProgram.name,
        clonedFrom: programId
      }
    });

    return clonedProgram;
  }

  /**
   * Get program statistics (admin/creator only)
   */
  async getProgramStats(programId, userId, userRole) {
    const program = await models.Program.findByPk(programId);

    if (!program) {
      throw new NotFoundError('Program not found');
    }

    // Check permissions
    if (userRole !== 'admin' && program.createdBy !== userId) {
      throw new ForbiddenError('You do not have permission to view program statistics');
    }

    const [enrollmentStats, completionStats] = await Promise.all([
      models.Enrollment.findAll({
        where: { programId },
        attributes: [
          'status',
          [sequelize.fn('COUNT', sequelize.col('id')), 'count']
        ],
        group: ['status'],
        raw: true
      }),
      models.Enrollment.findAll({
        where: { 
          programId,
          status: 'program_completed'
        },
        attributes: [
          [sequelize.fn('AVG', sequelize.col('overall_progress_percentage')), 'avgProgress'],
          [sequelize.fn('AVG', sequelize.col('total_points_earned')), 'avgPoints']
        ],
        raw: true
      })
    ]);

    return {
      program: {
        id: program.id,
        name: program.name,
        status: program.status,
        currentEnrollments: program.currentEnrollments,
        maxEnrollments: program.maxEnrollments,
        rating: program.rating,
        totalReviews: program.totalReviews
      },
      enrollments: {
        byStatus: enrollmentStats,
        total: program.currentEnrollments
      },
      completion: {
        averageProgress: completionStats[0]?.avgProgress || 0,
        averagePoints: completionStats[0]?.avgPoints || 0
      }
    };
  }
}

module.exports = new ProgramService();

