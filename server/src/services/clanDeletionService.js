'use strict';

/**
 * Deleting a clan.
 *
 * A clan is where people were placed, so deleting one is never quiet: the
 * preview says what goes with it and what stands in the way, and the delete
 * refuses a clan that still has people or history in it unless the admin
 * deliberately forces it (and has typed its name to do so, client-side).
 *
 * What happens to the rest, by the database's own rules
 * (`pg_constraint` on clans, checked against production):
 *   - kept: people's accounts and enrollments; the work handed out in the clan
 *     and everything submitted against it (`assigned_tasks.clan_id` is SET NULL,
 *     so a mentee keeps their tasks, hand-ins and reviews); invites, progress,
 *     notifications and handover history, which simply stop naming the clan.
 *   - removed with it: memberships (by hand — the FK is SET NULL, which would
 *     leave member rows belonging to nothing), badges, blockers and delay
 *     events (RESTRICT / NO ACTION, so by hand), and what CASCADEs: join
 *     requests, certificate approvals, review sessions, nominations and
 *     discussion groups.
 *
 * A selection round is deleted by the round's own rules
 * (`intakeDeletionService.deleteRound`).
 */

const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { NotFoundError, ConflictError } = require('../utils/errors/errorTypes');
const { isPoolClan } = require('../config/clanKinds');
const { createAuditLog } = require('../utils/auditContext');

const LIVE = ['active', 'paused'];

class ClanDeletionService {
  async _clan(clanId) {
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'name', 'kind', 'programId', 'status'] });
    if (!clan) throw new NotFoundError('Clan not found');
    return clan;
  }

  /** What deleting this clan would take with it, and what stands in the way. */
  async preview(clanId) {
    const clan = await this._clan(clanId);
    if (isPoolClan(clan)) {
      const intakeDeletionService = require('./intakeDeletionService');
      return intakeDeletionService.previewRound(clanId);
    }

    const count = (model, where) => (model ? model.count({ where }).catch(() => 0) : 0);
    // Only what goes with it: the work handed out in the clan is kept (its
    // tasks just stop naming the clan), so it is not counted here.
    const [mentees, mentors, approvals, reviewSessions, nominations, badges] = await Promise.all([
      count(models.ClanMembership, { clanId, role: 'mentee', status: { [Op.in]: LIVE } }),
      count(models.ClanMembership, { clanId, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: { [Op.in]: LIVE } }),
      count(models.CertificateClanApproval, { clanId }),
      count(models.CohortReviewSession, { clanId }),
      count(models.PerformanceNomination, { clanId }),
      count(models.UserBadge, { clanId }),
    ]);

    const blockers = [];
    if (mentees) {
      blockers.push({
        key: 'mentees',
        count: mentees,
        text: `${mentees} mentee(s) are still in this clan. They keep their account, enrollment and work, but will have no clan until they are placed again. Moving them first keeps their place (Handover pool → Move clans).`,
      });
    }
    const unpaid = await models.AbsenceCharge.count({ where: { clanId: clan.id, status: 'open' } });
    if (unpaid) {
      blockers.push({
        key: 'absence_charges',
        count: unpaid,
        text: `${unpaid} absence fine(s) or refund(s) are still open in this clan. The record is kept, but they can no longer be collected or given back. Settle or waive them first.`,
      });
    }
    const sent = await models.AbsencePayment.count({ where: { clanId: clan.id, status: 'waiting' } });
    if (sent) {
      blockers.push({
        key: 'absence_payments',
        count: sent,
        text: `${sent} payment(s) a mentee sent are waiting for confirmation in this clan. Confirm or reject them first, or nobody can answer them.`,
      });
    }
    const history = approvals + reviewSessions + nominations + badges;
    if (history) {
      blockers.push({
        key: 'history',
        count: history,
        text: 'This clan has history that is deleted with it: '
          + [
            approvals && `${approvals} certificate approval(s)`,
            reviewSessions && `${reviewSessions} review session(s)`,
            nominations && `${nominations} nomination(s)`,
            badges && `${badges} badge(s)`,
          ].filter(Boolean).join(', ') + '.',
      });
    }

    return {
      kind: 'clan',
      id: clan.id,
      name: clan.name,
      counts: { mentees, mentors, approvals, reviewSessions, nominations, badges },
      blockers,
    };
  }

  /** Delete a clan. Refuses one with people or history in it unless `force`. */
  async delete(clanId, { force = false } = {}, actor = null) {
    const clan = await this._clan(clanId);
    if (isPoolClan(clan)) {
      const intakeDeletionService = require('./intakeDeletionService');
      return intakeDeletionService.deleteRound(clanId, { force }, actor);
    }

    const preview = await this.preview(clanId);
    if (preview.blockers.length && !force) {
      throw new ConflictError(`This clan is not empty: ${preview.blockers.map((b) => b.text).join(' ')}`);
    }

    await sequelize.transaction(async (transaction) => {
      // RESTRICT / NO ACTION: these refuse the delete rather than cascading.
      await models.UserBadge.destroy({ where: { clanId }, transaction });
      await models.Blocker.destroy({ where: { clanId }, transaction });
      await models.DelayEvent.destroy({ where: { clanId }, transaction });
      // Handover history stays; it just stops naming a clan that is gone.
      await models.HandoverPoolEntry.update({ fromClanId: null }, { where: { fromClanId: clanId }, transaction });
      await models.HandoverPoolEntry.update({ claimedClanId: null }, { where: { claimedClanId: clanId }, transaction });
      await models.StandingClanRequest.update({ createdClanId: null }, { where: { createdClanId: clanId }, transaction });
      // SET NULL would orphan them; a membership of nothing means nothing.
      await models.ClanMembership.destroy({ where: { clanId }, transaction });
      await models.Clan.destroy({ where: { id: clanId }, transaction });
    });

    await createAuditLog({
      userId: actor?.id || null,
      action: 'CLAN_DELETED',
      entityType: 'Clan',
      entityId: clanId,
      oldValues: { name: preview.name, programId: clan.programId, counts: preview.counts, forced: Boolean(force && preview.blockers.length) },
    }).catch(() => {});

    return { deleted: true, ...preview };
  }
}

module.exports = new ClanDeletionService();
