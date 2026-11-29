/**
 * The review queue for a selection round.
 *
 * `poolReviewService` is the same thing for the older `CandidatePool`, and it
 * finds work through `poolMemberId` — a column round work does not use. A
 * round's work hangs off the CLAN, so this finds it there and is otherwise
 * deliberately the same shape, because the screen is the same screen.
 *
 * Reviewing itself is the shared engine (`submissionService.reviewSubmission`
 * — decision, rating, feedback, acceptance criteria, request changes). This
 * service only finds what is waiting in ONE round and proves a submission
 * belongs to the round the reviewer is acting in.
 *
 * It exists because the round had nowhere to review from at all: the old pool
 * had this screen, the round pointed at the clan instead, and the two live
 * rounds carry no mentors — so an admin looking at "3 waiting for a review"
 * had no way to do one.
 */
const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ValidationError, ForbiddenError } = require('../utils/errors/errorTypes');
const { isPoolClan } = require('../config/clanKinds');

const poolClanService = require('./poolClanService');

const TaskModel = () => models.AssignedTask.scope('withPoolWork');

class PoolClanReviewService {
  async _round(clanId) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Round not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');
    return clan;
  }

  /** Latest pending version per piece of work in this round, oldest first. */
  async queue(clanId) {
    const clan = await this._round(clanId);
    const submissions = await models.TaskSubmission.findAll({
      where: { status: { [Op.in]: ['pending', 'reviewing'] } },
      include: [{
        model: TaskModel(),
        as: 'assignedTask',
        required: true,
        attributes: ['id', 'status', 'dueDate', 'isLate', 'menteeId', 'roadmapTaskId', 'currentSubmissionVersion'],
        where: { clanId, status: 'submitted' },
        include: [
          {
            model: models.User, as: 'mentee', required: false,
            attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl'],
          },
          { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['id', 'title', 'type', 'difficulty'] },
        ],
      }],
      // task_submissions has no created_at (timestamps: false); submitted_at is its clock.
      order: [['submittedAt', 'ASC']],
    });

    const latest = new Map();
    for (const s of submissions) {
      const prev = latest.get(s.assignedTaskId);
      if (!prev || s.version > prev.version) latest.set(s.assignedTaskId, s);
    }

    // Who each piece belongs to, as the round knows them: the selection record
    // carries the level and the name an invited candidate was imported under.
    const members = await models.PoolMember.findAll({
      where: { clanId }, attributes: ['id', 'userId', 'email', 'level', 'details'],
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'], required: false }],
    });
    const memberByUser = new Map(members.filter((m) => m.userId).map((m) => [m.userId, m]));

    return [...latest.values()].map((s) => {
      const t = s.assignedTask;
      const member = t.menteeId ? memberByUser.get(t.menteeId) : null;
      const user = t.mentee;
      return {
        submissionId: s.id,
        taskId: t.id,
        version: s.version,
        submittedAt: s.submittedAt,
        isLate: t.isLate,
        kind: 'task',
        title: t.roadmapTask?.title || 'Work',
        assignmentId: t.roadmapTaskId || null,
        // What approving it is worth, on this round's own curve.
        points: poolClanService.difficultyPoints(clan)[t.roadmapTask?.difficulty || 'medium']
          ?? poolClanService.difficultyPoints(clan).medium,
        required: true,
        level: member?.level || null,
        member: {
          id: member?.id || t.menteeId,
          userId: t.menteeId,
          email: user?.email || member?.email || '',
          name: `${user?.firstName || ''} ${user?.lastName || ''}`.trim()
            || (member ? models.PoolMember.displayName(member) : '')
            || user?.email || member?.email || 'Candidate',
          avatarUrl: user?.profilePictureUrl || null,
        },
      };
    });
  }

  /** Prove this submission is part of THIS round before anybody acts on it. */
  async _ownedSubmission(clanId, submissionId) {
    const submission = await require('./submissionService').getSubmissionById(submissionId, { includePoolWork: true });
    const task = submission.assignedTask;
    if (!task || task.clanId !== clanId) throw new NotFoundError('That work is not part of this round');
    return { submission, task };
  }

  /** One submission with the work's brief and every earlier version. */
  async detail(clanId, submissionId) {
    const clan = await this._round(clanId);
    const { submission, task } = await this._ownedSubmission(clanId, submissionId);
    const history = await models.TaskSubmission.findAll({
      where: { assignedTaskId: task.id },
      include: [
        { model: models.TaskSubmissionFile, as: 'files' },
        { model: models.TaskFeedback, as: 'feedback' },
      ],
      order: [['version', 'DESC']],
    });
    const curve = poolClanService.difficultyPoints(clan);
    return {
      submissionId: submission.id,
      task: {
        id: task.id,
        status: task.status,
        kind: 'task',
        title: task.roadmapTask?.title || task.titleOverride || 'Work',
        assignmentId: task.roadmapTaskId || null,
        points: curve[task.roadmapTask?.difficulty || 'medium'] ?? curve.medium,
        required: true,
        description: task.roadmapTask?.description,
        deliverable: task.roadmapTask?.deliverable,
        acceptanceCriteria: task.roadmapTask?.acceptanceCriteria || [],
        dueDate: task.dueDate,
        isLate: task.isLate,
      },
      candidate: task.mentee
        ? {
          id: task.mentee.id,
          name: `${task.mentee.firstName || ''} ${task.mentee.lastName || ''}`.trim() || task.mentee.email,
          email: task.mentee.email,
        }
        : null,
      versions: history,
    };
  }

  /**
   * Review a submission in this round. A rating is required: it is the number
   * the round's score is built from, so it must be the reviewer's deliberate
   * choice and never a default.
   */
  async review(clanId, submissionId, body, actor) {
    const { task } = await this._ownedSubmission(clanId, submissionId);
    if (task.menteeId && task.menteeId === actor.id) throw new ForbiddenError('You cannot review your own work');

    const rating = Number(body.rating);
    if (body.rating === undefined || body.rating === null || body.rating === ''
      || !Number.isFinite(rating) || rating < 0 || rating > 5) {
      throw new ValidationError('Give a rating from 0 to 5 — it is what the round score is built from');
    }
    const decision = body.decision || (body.isApproved ? 'approved' : 'changes');
    if (!['approved', 'approved_notes', 'changes', 'rejected'].includes(decision)) {
      throw new ValidationError('Unknown decision');
    }
    const isApproved = decision === 'approved' || decision === 'approved_notes';
    const feedbackText = String(body.feedbackText || '').trim();
    if (!isApproved && !feedbackText && !String(body.revisionNotes || '').trim()) {
      throw new ValidationError('Say what needs to change so the candidate can act on it');
    }

    await require('./submissionService').reviewSubmission(submissionId, actor.id, {
      rating,
      feedbackText: feedbackText || null,
      inlineFeedback: Array.isArray(body.inlineFeedback) ? body.inlineFeedback : null,
      isApproved,
      decision,
      revisionNotes: body.revisionNotes || null,
      checkedCriteria: Array.isArray(body.checkedCriteria) ? body.checkedCriteria : null,
    });
    return this.detail(clanId, submissionId);
  }
}

module.exports = new PoolClanReviewService();
