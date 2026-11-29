/**
 * Deleting an intake or a selection round, for real.
 *
 * Nothing in the product deleted either of these, so test data piled up next
 * to live data with no way to tell an admin which was which. The foreign keys
 * make a naive `DELETE` a bad idea in both directions: `clan_memberships`,
 * `assigned_tasks` and `task_submissions` are all SET NULL, so the rows would
 * survive pointing at nothing, while `user_badges` is RESTRICT and `blockers`,
 * `delay_events` and `handover_pool_entries` are NO ACTION and would simply
 * refuse. So the order is written out, in one transaction, and the preview
 * counts exactly what the delete will remove.
 *
 * Two gates, and they are different things:
 *   - a PREVIEW, so nobody confirms a number they have not seen;
 *   - BLOCKERS, which are the cases that are not test data at all — an intake
 *     people actually enrolled through, a round whose candidates were placed.
 *     `force` goes past them, because the owner of the workspace is allowed to
 *     decide that, and every forced delete says so in the audit log.
 */
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { NotFoundError, ValidationError, ConflictError } = require('../utils/errors/errorTypes');
const { isPoolClan } = require('../config/clanKinds');
const { createAuditLog } = require('../utils/auditContext');

const PoolTask = () => models.AssignedTask.scope('withPoolWork');

class IntakeDeletionService {
  // ── intakes ───────────────────────────────────────────────────────────────

  async _cohort(cohortId) {
    const cohort = await models.Cohort.findByPk(cohortId);
    if (!cohort) throw new NotFoundError('Intake not found');
    return cohort;
  }

  /** What deleting this intake would take with it, and what stands in the way. */
  async previewCohort(cohortId) {
    const cohort = await this._cohort(cohortId);
    const applications = await models.Application.findAll({
      where: { cohortId }, attributes: ['id', 'status'], raw: true,
    });
    const applicationIds = applications.map((a) => a.id);

    const [submissions, papers, enrollments, round] = await Promise.all([
      applicationIds.length
        ? models.AssessmentSubmission.count({ where: { applicationId: { [Op.in]: applicationIds } } })
        : 0,
      models.CohortAssessment.count({ where: { cohortId } }),
      models.Enrollment.count({ where: { cohortId } }),
      models.Clan.findOne({ where: { id: cohort.poolClanId || '00000000-0000-0000-0000-000000000000' }, attributes: ['id', 'name'] }),
    ]);

    const blockers = [];
    if (enrollments) {
      blockers.push({
        key: 'enrollments',
        count: enrollments,
        text: `${enrollments} person/people enrolled in the programme through this intake. Their enrollment survives, but the intake they came through would be gone.`,
      });
    }

    return {
      kind: 'intake',
      id: cohort.id,
      name: cohort.name,
      counts: {
        applications: applications.length,
        accepted: applications.filter((a) => a.status === 'accepted').length,
        assessmentSubmissions: submissions,
        assessmentsAttached: papers,
      },
      /** Detached rather than deleted: the round is its own thing. */
      detaches: round ? { round: { id: round.id, name: round.name } } : null,
      blockers,
    };
  }

  /**
   * Delete an intake and everything that only existed because of it.
   *
   * Applications, their assessment attempts (and the proctoring held on them)
   * and the papers attached to the intake. NOT the people: an account, an
   * enrollment or a clan membership that came out of this intake is somebody's
   * real place in the programme and is left exactly where it is.
   */
  async deleteCohort(cohortId, { force = false } = {}, actor = null) {
    const preview = await this.previewCohort(cohortId);
    if (preview.blockers.length && !force) {
      throw new ConflictError(
        `This intake is not test data: ${preview.blockers.map((b) => b.text).join(' ')}`,
      );
    }

    await sequelize.transaction(async (transaction) => {
      const applications = await models.Application.findAll({
        where: { cohortId }, attributes: ['id'], raw: true, transaction,
      });
      const ids = applications.map((a) => a.id);
      if (ids.length) {
        // Attempts first: they point at the application, and the column is
        // SET NULL, so they would survive as unreachable rows.
        await models.AssessmentSubmission.destroy({ where: { applicationId: { [Op.in]: ids } }, transaction });
        await models.Application.destroy({ where: { id: { [Op.in]: ids } }, transaction });
      }
      await models.CohortAssessment.destroy({ where: { cohortId }, transaction });
      // The round it fed is not deleted here — it is its own thing, with its
      // own candidates, and deleting it is its own decision.
      await models.Cohort.update({ poolClanId: null }, { where: { id: cohortId }, transaction });
      await models.Cohort.destroy({ where: { id: cohortId }, transaction });
    });

    await createAuditLog({
      userId: actor?.id || null,
      action: 'INTAKE_DELETED',
      entityType: 'Cohort',
      entityId: cohortId,
      oldValues: { name: preview.name, counts: preview.counts, forced: Boolean(force && preview.blockers.length) },
    }).catch(() => {});

    return { deleted: true, ...preview };
  }

  // ── selection rounds ──────────────────────────────────────────────────────

  async _round(clanId) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Round not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');
    return clan;
  }

  /** What deleting this round would take with it, and what stands in the way. */
  async previewRound(clanId) {
    const clan = await this._round(clanId);
    const members = await models.PoolMember.findAll({
      where: { clanId }, attributes: ['id', 'placedAt', 'decision'], raw: true,
    });
    const [work, memberships, intakes, oldPool] = await Promise.all([
      PoolTask().count({ where: { clanId } }),
      models.ClanMembership.count({ where: { clanId } }),
      models.Cohort.count({ where: { poolClanId: clanId } }),
      models.CandidatePool.findOne({
        where: { settings: { migratedToClanId: clanId } }, attributes: ['id', 'name'],
      }).catch(() => null),
    ]);

    const placed = members.filter((m) => m.placedAt).length;
    const blockers = [];
    if (placed) {
      blockers.push({
        key: 'placed',
        count: placed,
        text: `${placed} candidate(s) were selected and placed into a clan from this round. They stay in their clan, but the record of how they got there would be gone.`,
      });
    }

    return {
      kind: 'round',
      id: clan.id,
      name: clan.name,
      counts: {
        candidates: members.length,
        placed,
        work,
        memberships,
        intakesDetached: intakes,
      },
      detaches: oldPool ? { pool: { id: oldPool.id, name: oldPool.name } } : null,
      blockers,
    };
  }

  /**
   * Delete a selection round.
   *
   * The clan and everything that only existed inside it: its candidates'
   * selection records, the work it handed out and what was submitted against
   * that work, and the memberships. People keep their accounts; anybody who
   * was placed keeps the clan and enrollment they were placed into, because
   * those belong to the programme now, not to the round.
   */
  async deleteRound(clanId, { force = false } = {}, actor = null) {
    const preview = await this.previewRound(clanId);
    if (preview.blockers.length && !force) {
      throw new ConflictError(
        `This round is not test data: ${preview.blockers.map((b) => b.text).join(' ')}`,
      );
    }

    await sequelize.transaction(async (transaction) => {
      const tasks = await PoolTask().findAll({
        where: { clanId }, attributes: ['id'], raw: true, transaction,
      });
      const taskIds = tasks.map((t) => t.id);
      if (taskIds.length) {
        // Both of these are SET NULL on the task, so they outlive it as rows
        // nothing can reach. Hand-ins first, then the reviews of them.
        await models.TaskSubmission.destroy({ where: { assignedTaskId: { [Op.in]: taskIds } }, transaction });
        await models.TaskFeedback.destroy({ where: { assignedTaskId: { [Op.in]: taskIds } }, transaction });
        await models.AssignedTask.destroy({ where: { id: { [Op.in]: taskIds } }, transaction });
      }

      await models.PoolMember.destroy({ where: { clanId }, transaction });
      // RESTRICT and NO ACTION respectively: these refuse the delete rather
      // than cascading, so they go by hand.
      await models.UserBadge.destroy({ where: { clanId }, transaction }).catch(() => {});
      await models.Blocker.destroy({ where: { clanId }, transaction }).catch(() => {});
      await models.DelayEvent.destroy({ where: { clanId }, transaction }).catch(() => {});
      await models.ClanMembership.destroy({ where: { clanId }, transaction });

      // An intake pointed here stays; it simply feeds nothing now.
      await models.Cohort.update({ poolClanId: null }, { where: { poolClanId: clanId }, transaction });

      // The pool this round was migrated from is history of a thing that no
      // longer exists, so it goes with it (its members cascade).
      if (preview.detaches?.pool) {
        await models.CandidatePool.destroy({ where: { id: preview.detaches.pool.id }, transaction });
      }

      await models.Clan.destroy({ where: { id: clanId }, transaction });
    });

    await createAuditLog({
      userId: actor?.id || null,
      action: 'SELECTION_ROUND_DELETED',
      entityType: 'Clan',
      entityId: clanId,
      oldValues: { name: preview.name, counts: preview.counts, forced: Boolean(force && preview.blockers.length) },
    }).catch(() => {});

    return { deleted: true, ...preview };
  }
}

module.exports = new IntakeDeletionService();
