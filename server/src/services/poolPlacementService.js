/**
 * poolPlacementService — selected candidates into clans.
 *
 * "Selected" and "placed" are different facts. A selection can stand while a
 * placement fails (the clan filled up, it has no lead mentor), so each
 * selected member carries its own placement progress:
 *   placedAt                set only once the clan membership exists (and, for a
 *                           cohort clan, the enrollment in that clan's programme)
 *   placement.status        'pending' | 'failed' (with placement.error)
 *   placement.targetClanId  the planned clan
 *
 * Placement goes through `clanService.addMember` — the normal path, which
 * creates the enrollment, the clan membership and the mentee profile — inside
 * one transaction per person, holding a lock on the clan row so two runs can
 * never squeeze past its capacity. Retrying is always safe: a placed member is
 * skipped, and an existing membership counts as success rather than an error.
 *
 * A round may place into ANY programme's clans, cohort or standing — its own
 * by default. Another programme's clan needs `pool.select` at that programme,
 * checked when the clan is chosen and again when the person is placed.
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
const { ValidationError, AuthorizationError } = require('../utils/errors/errorTypes');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const poolService = require('./poolService');
const { OPERATIONAL_CLAN_STATUSES, isClanOperational } = require('../config/clanStatus');
const clanBoard = require('./clanBoard');
const { suggest } = require('./clanSuggest');
const { PERMISSIONS: P } = require('../config/permissions');
const { COHORT, STANDING, isProgrammeClan, isPoolClan } = require('../config/clanKinds');

class PlacementProblem extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SEATED = ['active', 'paused'];
// Selected and not placed yet: the people placement works on.
const TO_PLACE = (round) => ({ ...round.memberWhere, decision: 'selected', placedAt: null });

// Somewhere a selected candidate can live: a cohort clan that is not frozen, or
// a standing clan. Never another selection round.
const OPEN_CLAN = {
  status: { [Op.in]: OPERATIONAL_CLAN_STATUSES },
  kind: { [Op.in]: [COHORT, STANDING] },
  frozenAt: null,
};
const isOpenClan = (c) => isClanOperational(c.status) && !isPoolClan(c) && !c.frozenAt;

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
   * The programmes this person may place into from this round: null = all of
   * them, else ids. The round's own programme always counts, since every route
   * here already checked it. No actor means the system itself is asking about
   * targets a person was already authorised to choose.
   */
  async _allowedPrograms(round, actor) {
    if (!actor) return null;
    const ids = await require('./authzService').programsWhere(actor, P.POOL_SELECT);
    return ids === null ? null : [...new Set([round.programId, ...ids])];
  }

  /**
   * Refuse a clan this round may not send people to: a selection round, or a
   * clan of a programme the actor cannot place into. `keep` are clans already
   * chosen, which somebody else was entitled to choose.
   */
  async assertDestinations(round, clanIds, actor, { keep = [] } = {}) {
    const ids = [...new Set((clanIds || []).filter(Boolean))];
    if (!ids.length) return;
    const clans = await models.Clan.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name', 'kind', 'programId'] });
    if (clans.length !== ids.length) throw new ValidationError('One of those clans no longer exists');
    const pool = clans.find(isPoolClan);
    if (pool) throw new ValidationError(`${pool.name} is a selection round. Choose a cohort or standing clan`);
    const allowed = await this._allowedPrograms(round, actor);
    const kept = new Set(keep);
    const outside = allowed && clans.find((c) => !allowed.includes(c.programId) && !kept.has(c.id));
    if (outside) throw new AuthorizationError(`You cannot place people into ${outside.name}. It belongs to a programme you do not select for`);
  }

  /**
   * What the "which clan?" pickers of a round choose from: every programme the
   * caller may place into with how many open clans each has, the clans of one
   * of them (the round's own unless `programId` says otherwise), and the clans
   * already chosen for the round, whichever programme they are in.
   */
  async destinations(roundId, { programId = null } = {}, actor) {
    const round = await this._round(roundId);
    const allowed = await this._allowedPrograms(round, actor);
    const wanted = programId || round.programId;
    if (allowed && !allowed.includes(wanted)) throw new AuthorizationError('You cannot place people into that programme');

    const [programs, open, clans, chosen] = await Promise.all([
      models.Program.findAll({
        where: allowed ? { id: { [Op.in]: allowed } } : {}, attributes: ['id', 'name'], order: [['name', 'ASC']],
      }),
      models.Clan.findAll({
        where: { ...OPEN_CLAN, ...(allowed ? { programId: { [Op.in]: allowed } } : {}) }, attributes: ['id', 'programId'], raw: true,
      }),
      this._programClans(wanted),
      round.targetClanIds.length
        ? models.Clan.findAll({ where: { id: { [Op.in]: round.targetClanIds } }, attributes: clanBoard.CLAN_ATTRIBUTES, order: [['name', 'ASC']] })
        : [],
    ]);
    const counts = new Map();
    for (const c of open) counts.set(c.programId, (counts.get(c.programId) || 0) + 1);
    const state = await this._clanState([...new Map([...clans, ...chosen].map((c) => [c.id, c])).values()]);
    return {
      programId: wanted,
      ownProgramId: round.programId,
      programs: programs.map((p) => ({ id: p.id, name: p.name, clanCount: counts.get(p.id) || 0 })),
      clans: clans.map((c) => state.get(c.id)),
      chosen: chosen.map((c) => state.get(c.id)),
    };
  }

  /** Every clan of one programme that can take people, cohort and standing. */
  async _programClans(programId) {
    return models.Clan.findAll({ where: { ...OPEN_CLAN, programId }, attributes: clanBoard.CLAN_ATTRIBUTES, order: [['name', 'ASC']] });
  }

  /**
   * The clans on offer, and which of them may be SUGGESTED.
   *
   * On offer: the clans of `programId` when one is named, else the round's
   * chosen clans, else its own programme's. Inactive clans are included so an
   * admin can still choose one by hand; they are never proposed.
   *
   * Suggested: the round's chosen clans among them; with none chosen, the
   * cohort clans, and standing ones only where the programme has nothing else.
   */
  async _clans(round, { clanIds = null, programId = null, alsoIds = [], actor = null } = {}) {
    const allowed = await this._allowedPrograms(round, actor);
    const reachable = (c) => !allowed || allowed.includes(c.programId);
    if (programId && allowed && !allowed.includes(programId)) throw new AuthorizationError('You cannot place people into that programme');

    const named = clanIds?.length ? clanIds : (programId ? [] : round.targetClanIds);
    const byId = (ids) => models.Clan.findAll({ where: { id: { [Op.in]: ids } }, attributes: clanBoard.CLAN_ATTRIBUTES, order: [['name', 'ASC']] });
    const clans = (named.length ? await byId(named) : await this._programClans(programId || round.programId))
      .filter((c) => reachable(c) && !isPoolClan(c));

    const targets = new Set(named.length ? named : round.targetClanIds);
    let suggestable = clans.filter((c) => targets.has(c.id));
    if (!suggestable.length) suggestable = clans.filter(isProgrammeClan);
    if (!suggestable.length) suggestable = clans;

    // A clan already planned for somebody stays on offer, wherever it is.
    const have = new Set(clans.map((c) => c.id));
    const missing = [...new Set(alsoIds.filter((id) => id && !have.has(id)))];
    if (missing.length) clans.push(...(await byId(missing)).filter((c) => reachable(c) && !isPoolClan(c)));
    return { clans, suggestable: new Set(suggestable.map((c) => c.id)) };
  }

  /**
   * The shared clan board (clanBoard), plus what a round needs on top: whether
   * the clan can take a placement at all. `fill` is the seated count, kept
   * under its old name for the screens that read it.
   */
  async _clanState(clans) {
    const cards = await clanBoard.board(clans, {
      problemOf: (c, card) => {
        if (!isOpenClan(c)) return 'This clan is not open for placement';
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
   * the round evenly. Inactive clans are never proposed. `programId` plans
   * against another programme's clans instead of the round's own.
   */
  async preview(roundId, { clanIds = null, memberIds = null, programId = null } = {}, actor = null) {
    const round = await this._round(roundId);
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
    const { clans, suggestable } = await this._clans(round, {
      clanIds, programId, actor,
      // Asked for one programme (or some clans), the answer is only about those.
      alsoIds: programId || clanIds?.length ? [] : members.map((m) => m.placement?.targetClanId),
    });
    const state = await this._clanState(clans);
    const genders = await this._applicationGenders(members);
    const people = members.map((m) => ({
      key: m.id,
      level: m.level || null,
      gender: m.user?.gender || genders.get(m.applicationId) || null,
      preferredClanId: m.placement?.targetClanId || null,
      preferredLabel: 'Chosen clan',
    }));
    const cards = [...state.values()];
    // In order, each counting the people already proposed. A clan outside the
    // suggestable ones is only ever proposed to the person it was chosen for.
    const planned = new Map();
    const picks = people.map((p) => {
      const pick = suggest(p, cards.filter((c) => suggestable.has(c.id) || c.id === p.preferredClanId), { planned });
      if (pick.clanId) planned.set(pick.clanId, (planned.get(pick.clanId) || 0) + 1);
      return pick;
    });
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
    const totalRoom = cards.filter((c) => !c.problem && suggestable.has(c.id)).reduce((s, c) => s + (c.cap ? Math.max(0, c.cap - c.fill) : Infinity), 0);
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
    await this.assertDestinations(round, clanIds, actor);
    const members = await models.PoolMember.findAll({ where: { ...TO_PLACE(round), id: { [Op.in]: targets.map((t) => t.memberId) } } });
    for (const member of members) {
      const t = targets.find((x) => x.memberId === member.id);
      await member.update({ placement: { ...(member.placement || {}), targetClanId: t.clanId || null } });
    }
    await poolService.auditOn(round.entityType, round.id, actor.id, 'POOL_PLACEMENT_PLANNED', { saved: members.length, clanIds });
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
    const allowed = await this._allowedPrograms(round, actor);
    const results = [];
    for (const { id } of members) results.push(await this._placeOne(round, id, allowed));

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

  async _placeOne(round, memberId, allowedPrograms = null) {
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
        if (!targetClanId) throw new PlacementProblem('no_clan', 'No clan chosen. Plan the placement first');

        const clan = await models.Clan.findByPk(targetClanId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!clan) throw new PlacementProblem('clan_missing', 'The chosen clan no longer exists');
        if (allowedPrograms && !allowedPrograms.includes(clan.programId)) {
          throw new PlacementProblem('wrong_program', `${clan.name} is in a programme you do not select for`);
        }
        // An inactive clan still takes someone the admin chose for it: inactive
        // only keeps the SYSTEM from proposing it.
        // Never into another selection round.
        if (!isOpenClan(clan)) {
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

        // A standing clan outlived its programme: joining it enrolls nobody.
        const enrollment = isProgrammeClan(clan) ? await this._settleEnrollment(round, member, clan, transaction) : null;

        await member.update({
          placedClanId: clan.id, placedEnrollmentId: enrollment?.id || null, placedAt: new Date(),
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

  /** The enrollment `addMember` made in the CLAN's programme, made active and given its cohort. */
  async _settleEnrollment(round, member, clan, transaction) {
    const enrollment = await models.Enrollment.findOne({
      where: { menteeId: member.userId, programId: clan.programId }, transaction,
    });
    if (!enrollment) throw new PlacementProblem('no_enrollment', 'The enrollment was not created');
    const patch = {};
    if (!enrollment.cohortId) {
      // A pool can draw from several cohorts, so the enrollment takes the
      // cohort the candidate applied through — when it is this programme's.
      // (Older pools pinned one cohort; that still wins.) A cohort belongs to
      // one programme, so a clan of another programme gets none of them.
      let cohortId = clan.programId === round.programId ? round.cohortId || null : null;
      if (!cohortId && member.applicationId) {
        const application = await models.Application.findByPk(member.applicationId, {
          attributes: ['id'], include: [{ model: models.Cohort, as: 'cohort', attributes: ['id', 'programId'] }], transaction,
        });
        if (application?.cohort?.programId === clan.programId) cohortId = application.cohort.id;
      }
      if (cohortId) patch.cohortId = cohortId;
    }
    if (['pending_approval', 'pending_match', 'rejected', 'dropped'].includes(enrollment.status)) patch.status = 'active';
    if (Object.keys(patch).length) await enrollment.update(patch, { transaction });
    return enrollment;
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
