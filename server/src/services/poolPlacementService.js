/**
 * poolPlacementService — selected candidates into clans.
 *
 * "Selected" and "placed" are different facts. A selection can stand while a
 * placement fails (the clan filled up, it has no lead mentor), so each
 * selected member carries its own placement progress:
 *   placedAt                set only once enrollment AND clan membership exist
 *   placement.status        'pending' | 'failed' (with placement.error)
 *   placement.targetClanId  the planned clan
 *
 * Placement goes through `clanService.addMember` — the normal path, which
 * creates the enrollment, the clan membership and the mentee profile — inside
 * one transaction per person, holding a lock on the clan row so two runs can
 * never squeeze past its capacity. Retrying is always safe: a placed member is
 * skipped, and an existing membership counts as success rather than an error.
 *
 * It serves BOTH kinds of selection round. A round is either a `CandidatePool`
 * or a clan of kind 'pool' (migration 160), and the only things placement
 * needs of one are its programme, its name, the cohort an enrollment should
 * land in, the clans it targets and how to find its selected candidates. So a
 * round is resolved once into that handful of facts, and everything below is
 * written against those rather than against either shape — one implementation,
 * one audit trail, no second copy to drift.
 */
const crypto = require('crypto');
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { ValidationError } = require('../utils/errors/errorTypes');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const poolService = require('./poolService');
const { OPERATIONAL_CLAN_STATUSES, isClanOperational } = require('../config/clanStatus');
const clanBoard = require('./clanBoard');
const { plan: planClans } = require('./clanSuggest');
const { isProgrammeClan, isNonProgrammeClan, isPoolClan } = require('../config/clanKinds');

class PlacementProblem extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SEATED = ['active', 'paused'];
// Selected and not placed yet: the people placement works on.
const TO_PLACE = (round) => ({ ...round.memberWhere, decision: 'selected', placedAt: null });

class PoolPlacementService {
  /**
   * The round, reduced to what placement needs of it.
   *
   * A clan round is tried first and only accepted when it really is one, so a
   * clan id can never be mistaken for a pool id or the other way round.
   */
  async _round(roundId) {
    const clan = await models.Clan.findByPk(roundId, {
      attributes: ['id', 'name', 'kind', 'programId', 'status', 'frozenAt', 'selectionSettings'],
    });
    if (clan && isPoolClan(clan)) {
      const selection = require('./poolClanSelectionService');
      // The intake this round feeds, which is where a placed candidate's
      // enrollment belongs when their own application does not say.
      const cohort = await models.Cohort.findOne({ where: { poolClanId: clan.id }, attributes: ['id'] });
      return {
        id: clan.id,
        entityType: 'Clan',
        name: clan.name,
        programId: clan.programId,
        cohortId: cohort?.id || null,
        targetClanIds: clan.selectionSettings?.targetClanIds || [],
        // Only people still in the round (see poolClanService.inRound).
        memberWhere: { clanId: clan.id, ...(await require('./poolClanService').inRound(clan.id)) },
        assertActive: (what) => selection.assertActive(clan, what),
        notifyOperators: (args) => selection._notifyOperators(clan, args),
      };
    }
    const pool = await poolService.getPool(roundId);
    return {
      id: pool.id,
      entityType: 'CandidatePool',
      name: pool.name,
      programId: pool.programId,
      cohortId: pool.cohortId || null,
      targetClanIds: pool.settings?.targetClanIds || [],
      memberWhere: { poolId: pool.id },
      assertActive: (what) => poolService.assertActive(pool, what),
      notifyOperators: (args) => require('./poolScoringService')._notifyOperators(pool, args),
    };
  }

  /**
   * The clans a pool places into: its target list, else the programme's live
   * cohort clans. Inactive clans are included so an admin can still choose one
   * by hand; the preview never proposes them.
   */
  async _clans(round, clanIds = null) {
    const ids = clanIds?.length ? clanIds : round.targetClanIds;
    const where = { programId: round.programId };
    if (ids.length) where.id = { [Op.in]: ids };
    else Object.assign(where, { status: { [Op.in]: OPERATIONAL_CLAN_STATUSES }, kind: 'cohort', frozenAt: null });
    return models.Clan.findAll({ where, attributes: clanBoard.CLAN_ATTRIBUTES, order: [['name', 'ASC']] });
  }

  /**
   * The shared clan board (clanBoard), plus what a round needs on top: whether
   * the clan can take a placement at all. `fill` is the seated count, kept
   * under its old name for the screens that read it.
   */
  async _clanState(clans) {
    const cards = await clanBoard.board(clans, {
      problemOf: (c, card) => {
        if (!(isClanOperational(c.status) && isProgrammeClan(c) && !c.frozenAt)) return 'This clan is not open for placement';
        if (!card.lead) return 'This clan has no lead mentor';
        return null;
      },
    });
    return new Map(cards.map((card) => [card.id, { ...card, fill: card.seated, placeable: card.problem !== 'This clan is not open for placement' }]));
  }

  _why(clan) {
    return clan.problem || null;
  }

  /**
   * A capacity-aware plan for every selected, not-yet-placed candidate.
   * Nothing is written. Keeps each member's chosen clan while it still has
   * room; otherwise proposes a clan by the shared rules (clanSuggest): their
   * level first, then their gender, then the fewest ACTIVE mentees — counting
   * the people already proposed in this run, so one click on "Place" spreads
   * the round evenly. Inactive clans are never proposed.
   */
  async preview(roundId, { clanIds = null, memberIds = null } = {}) {
    const round = await this._round(roundId);
    const clans = await this._clans(round, clanIds);
    const state = await this._clanState(clans);
    // Named people (the move drawer) are previewed whether or not they are
    // selected yet — moving selects them — but never someone already placed,
    // withdrawn or disqualified.
    const where = Array.isArray(memberIds)
      ? {
        ...round.memberWhere,
        id: { [Op.in]: memberIds },
        placedAt: null,
        [Op.or]: [{ decision: null }, { decision: { [Op.notIn]: ['withdrawn', 'disqualified'] } }],
      }
      : TO_PLACE(round);
    const members = await models.PoolMember.findAll({
      where,
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'gender'] }],
      order: [['rank', 'ASC'], ['createdAt', 'ASC']],
    });
    const genders = await this._applicationGenders(members);
    const people = members.map((m) => ({
      key: m.id,
      level: m.level || null,
      gender: m.user?.gender || genders.get(m.applicationId) || null,
      preferredClanId: m.placement?.targetClanId || null,
      preferredLabel: 'Chosen clan',
    }));
    const cards = [...state.values()];
    const { rows: picks, planned } = planClans(people, cards);
    const rows = members.map((m, i) => {
      const pick = picks[i];
      return {
        memberId: m.id, name: models.PoolMember.displayName(m), email: m.email, userId: m.userId,
        level: m.level || null, gender: people[i].gender,
        currentClanId: m.placement?.targetClanId || null, proposedClanId: pick.clanId, proposedClanName: pick.clan?.name || null,
        placementStatus: models.PoolMember.placementStatus(m), placementError: m.placement?.error || null,
        reason: pick.reason, fit: pick.fit,
      };
    });
    const totalRoom = cards.filter((c) => !c.problem).reduce((s, c) => s + (c.cap ? Math.max(0, c.cap - c.fill) : Infinity), 0);
    return {
      clans: cards.map((c) => ({ ...c, planned: planned.get(c.id) || 0 })),
      // Proposals not yet saved as the plan — the UI applies them in one click.
      suggested: rows.filter((r) => r.proposedClanId && r.proposedClanId !== r.currentClanId).length,
      rows,
      unplaceable: rows.filter((r) => !r.proposedClanId).length,
      insufficientCapacity: Number.isFinite(totalRoom) && totalRoom < rows.length,
    };
  }

  /** The gender each applicant gave on their form, for people without one on their account. */
  async _applicationGenders(members) {
    const ids = [...new Set(members.filter((m) => !m.user?.gender && m.applicationId).map((m) => m.applicationId))];
    if (!ids.length) return new Map();
    const apps = await models.Application.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'responses'] });
    return new Map(apps.map((a) => [a.id, (a.responses || {}).gender || null]));
  }

  /** Save the chosen clan for each selected candidate (from the preview, edited or not). */
  async setTargets(roundId, targets, actor) {
    const round = await this._round(roundId);
    round.assertActive('plan placements');
    if (!Array.isArray(targets) || !targets.length) throw new ValidationError('Nothing to plan');
    const clanIds = [...new Set(targets.map((t) => t.clanId).filter(Boolean))];
    const clans = clanIds.length ? await models.Clan.findAll({ where: { id: { [Op.in]: clanIds } }, attributes: ['id', 'programId'] }) : [];
    if (clans.length !== clanIds.length || clans.some((c) => c.programId !== round.programId)) {
      throw new ValidationError('Every clan must belong to the pool\'s programme');
    }
    const members = await models.PoolMember.findAll({ where: { ...TO_PLACE(round), id: { [Op.in]: targets.map((t) => t.memberId) } } });
    for (const member of members) {
      const t = targets.find((x) => x.memberId === member.id);
      await member.update({ placement: { ...(member.placement || {}), targetClanId: t.clanId || null } });
    }
    await poolService.auditOn(round.entityType, round.id, actor.id, 'POOL_PLACEMENT_PLANNED', { saved: members.length });
    return { saved: members.length };
  }

  /**
   * Place every selected candidate who is not placed yet (or just the ones
   * named). One transaction per person; one failure never stops the others.
   */
  async place(roundId, { memberIds = null } = {}, actor) {
    const round = await this._round(roundId);
    round.assertActive('place candidates');
    const where = TO_PLACE(round);
    if (Array.isArray(memberIds)) where.id = { [Op.in]: memberIds };
    const members = await models.PoolMember.findAll({ where, attributes: ['id'], order: [['rank', 'ASC'], ['createdAt', 'ASC']] });
    const results = [];
    for (const { id } of members) results.push(await this._placeOne(round, id));

    const summary = { placed: 0, alreadyPlaced: 0, failed: 0 };
    for (const r of results) summary[r.result] += 1;
    await poolService.auditOn(round.entityType, round.id, actor.id, 'POOL_PLACEMENT_RUN', {
      ...summary, failures: results.filter((r) => r.result === 'failed').map((r) => ({ memberId: r.memberId, code: r.code, reason: r.reason })),
    });
    if (summary.failed) {
      await round.notifyOperators({
        title: `${round.name}: ${summary.failed} placement${summary.failed === 1 ? '' : 's'} failed`,
        message: [...new Set(results.filter((r) => r.result === 'failed').map((r) => r.reason))].slice(0, 3).join(' · '),
        relatedEntityId: crypto.randomUUID(),
        dedupeType: 'pool_placement_failed',
        exclude: actor.id,
        tab: 'placement',
      });
    }
    return { summary, results };
  }

  async _placeOne(round, memberId) {
    const clanService = require('./clanService');
    let outcome;
    try {
      outcome = await sequelize.transaction(async (transaction) => {
        const member = await models.PoolMember.findByPk(memberId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!member) throw new PlacementProblem('missing', 'Candidate not found');
        if (member.placedAt) return { result: 'alreadyPlaced', member };
        if (member.decision !== 'selected') throw new PlacementProblem('not_selected', 'This candidate is not selected');
        if (!member.userId) throw new PlacementProblem('no_account', 'This candidate has not activated their account');
        const targetClanId = member.placement?.targetClanId;
        if (!targetClanId) throw new PlacementProblem('no_clan', 'No clan chosen — plan the placement first');

        const clan = await models.Clan.findByPk(targetClanId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!clan) throw new PlacementProblem('clan_missing', 'The chosen clan no longer exists');
        if (clan.programId !== round.programId) throw new PlacementProblem('wrong_program', `${clan.name} is in a different programme`);
        // An inactive clan still takes someone the admin chose for it: inactive
        // only keeps the SYSTEM from proposing it.
        // Selected candidates are placed into a real programme clan — never
        // into a standing clan, and never into another selection round.
        if (!isClanOperational(clan.status) || isNonProgrammeClan(clan) || clan.frozenAt) {
          throw new PlacementProblem('clan_closed', `${clan.name} is not open for placement`);
        }
        const lead = await models.ClanMembership.findOne({
          where: { clanId: clan.id, role: 'lead_mentor', status: 'active' }, attributes: ['id'], transaction,
        });
        if (!lead) throw new PlacementProblem('no_mentor', `${clan.name} has no lead mentor`);

        const already = await models.ClanMembership.findOne({
          where: { clanId: clan.id, userId: member.userId, role: 'mentee', status: { [Op.in]: SEATED } },
          attributes: ['id'], transaction,
        });
        if (!already) {
          const seated = await models.ClanMembership.count({
            where: { clanId: clan.id, role: 'mentee', status: { [Op.in]: SEATED } }, transaction,
          });
          if (clan.maxMentees && seated >= clan.maxMentees) {
            throw new PlacementProblem('clan_full', `${clan.name} is full (${seated}/${clan.maxMentees})`);
          }
          // The normal placement: clan membership + enrollment + mentee profile.
          await clanService.addMember(clan.id, { userId: member.userId, role: 'mentee' }, null, { transaction });
        }

        const enrollment = await models.Enrollment.findOne({
          where: { menteeId: member.userId, programId: round.programId }, transaction,
        });
        if (!enrollment) throw new PlacementProblem('no_enrollment', 'The enrollment was not created');
        const patch = {};
        if (!enrollment.cohortId) {
          // A pool can draw from several cohorts, so the enrollment takes the
          // cohort the candidate applied through — when it is this programme's.
          // (Older pools pinned one cohort; that still wins.)
          let cohortId = round.cohortId || null;
          if (!cohortId && member.applicationId) {
            const application = await models.Application.findByPk(member.applicationId, {
              attributes: ['id'], include: [{ model: models.Cohort, as: 'cohort', attributes: ['id', 'programId'] }], transaction,
            });
            if (application?.cohort?.programId === round.programId) cohortId = application.cohort.id;
          }
          if (cohortId) patch.cohortId = cohortId;
        }
        if (['pending_approval', 'pending_match', 'rejected', 'dropped'].includes(enrollment.status)) patch.status = 'active';
        if (Object.keys(patch).length) await enrollment.update(patch, { transaction });

        await member.update({
          placedClanId: clan.id, placedEnrollmentId: enrollment.id, placedAt: new Date(),
          placement: { targetClanId: clan.id, attempts: (member.placement?.attempts || 0) + 1 },
        }, { transaction });
        return { result: 'placed', member, clan };
      });
    } catch (error) {
      const code = error instanceof PlacementProblem ? error.code : 'error';
      const reason = error.message || 'Placement failed';
      // Recorded outside the rolled-back transaction, and never over a success.
      const member = await models.PoolMember.findByPk(memberId).catch(() => null);
      if (member && !member.placedAt) {
        await member.update({
          placement: { ...(member.placement || {}), status: 'failed', error: reason.slice(0, 2000), attempts: (member.placement?.attempts || 0) + 1 },
        }).catch(() => {});
      }
      return { memberId, result: 'failed', code, reason };
    }

    if (outcome.result === 'placed') await this._announce(round, outcome.member, outcome.clan);
    return { memberId, result: outcome.result, clanId: outcome.clan?.id || outcome.member.placedClanId };
  }

  /** Only after the placement has committed: the candidate and the clan's mentor team hear. */
  async _announce(round, member, clan) {
    try {
      const user = await models.User.findByPk(member.userId, { attributes: ['id', 'firstName', 'lastName', 'email'] });
      await require('./notificationOrchestrator').dispatch({
        eventKey: NOTIFICATION_EVENTS.POOL_OUTCOME,
        recipients: [{ userId: member.userId }],
        payload: {
          title: `Welcome to ${clan.name}`,
          message: `You were selected in ${round.name} and placed in ${clan.name}. Your mentors will be in touch.`,
          actionUrl: '/mentee/dashboard',
          actionLabel: 'Go to my dashboard',
          relatedEntityType: 'pool_placement',
          relatedEntityId: member.id,
          emailSubject: `You're in: ${clan.name}`,
        },
        dedupe: { relatedEntityType: 'pool_placement', relatedEntityId: member.id },
      });
      if (user) await require('./authService')._notifyClanMentorsOfNewMentee({ clan: { id: clan.id, name: clan.name }, mentee: user });
    } catch (error) {
      console.error('[pool] placement notification failed:', error.message);
    }
  }
}

module.exports = new PoolPlacementService();
