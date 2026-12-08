const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ValidationError, ConflictError, ForbiddenError } = require('../utils/errors/errorTypes');
const { PERMISSIONS: P } = require('../config/permissions');
const cohortService = require('./cohortService');
const clanService = require('./clanService');
const notificationOrchestrator = require('./notificationOrchestrator');
const authzService = require('./authzService');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * promotionService - the mentee→co-mentor pipeline. Readiness/willingness are
 * computed from the mentee's real stats + working-style read, mirroring the
 * prototype's heuristic. Promotion grants the 'mentor' capability and an
 * optional co_mentor clan membership.
 */
class PromotionService {
  async _enrich(candidate) {
    const row = await cohortService.buildMenteeRow(candidate.menteeId);
    const profile = await models.MenteeProfile.findOne({ where: { userId: candidate.menteeId }, attributes: ['personality'] });
    const p = profile?.personality || {};
    const resilience = p.resilience ?? 50;
    const communication = p.communication ?? 50;
    const consistency = p.consistency ?? 50;

    const readiness = row ? clamp(row.absoluteProgress * 0.45 + row.onTimeRate * 0.35 + resilience * 0.2) : 0;
    const willingness = clamp(communication * 0.65 + consistency * 0.35);

    // Data-driven strength suggestions (quick-add chips) — only ones the mentee's
    // real stats actually support, so they're honest, not generic.
    const suggestedStrengths = [];
    if ((row?.onTimeRate ?? 0) >= 90) suggestedStrengths.push('Reliable — consistently on time');
    if ((row?.absoluteProgress ?? 0) >= 60) suggestedStrengths.push('Strong progress through the program');
    if (resilience >= 60) suggestedStrengths.push('Resilient under pressure');
    if (communication >= 60) suggestedStrengths.push('Communicates clearly');
    if (consistency >= 60) suggestedStrengths.push('Consistent week to week');
    if ((row?.openBlockers ?? 0) === 0) suggestedStrengths.push('Self-unblocks');
    if (row?.momentum === 'up') suggestedStrengths.push('Building momentum');

    // Who nominated + which clan it targets, for the admin review screen.
    const nominator = candidate.nominatedBy
      ? await models.User.findByPk(candidate.nominatedBy, { attributes: ['firstName', 'lastName'] })
      : null;
    const clan = candidate.targetClanId
      ? await models.Clan.findByPk(candidate.targetClanId, { attributes: ['id', 'name', 'programId'] })
      : null;

    return {
      id: candidate.id,
      menteeId: candidate.menteeId,
      stage: candidate.stage,
      motivation: candidate.motivation,
      strengths: candidate.strengths,
      availability: candidate.availability,
      decisionNote: candidate.decisionNote,
      targetClanId: candidate.targetClanId,
      targetClanName: clan?.name || null,
      nominatedBy: candidate.nominatedBy,
      nominatorName: nominator ? `${nominator.firstName} ${nominator.lastName}`.trim() : null,
      createdAt: candidate.createdAt,
      name: row?.name || 'Mentee',
      avatar: row?.avatar || '?',
      avatarUrl: row?.profilePictureUrl || null,
      program: row?.program || null,
      /**
       * Which programme this nomination belongs to, for the admin filter.
       * The clan the mentor nominated from is the better answer than the
       * mentee's enrolment — a co-mentor seat is a seat in a clan — so it
       * wins, and the enrolment is the fallback for a nomination made
       * without one.
       */
      programId: clan?.programId || row?.programId || null,
      level: row?.level || null,
      absoluteProgress: row?.absoluteProgress ?? 0,
      onTimeRate: row?.onTimeRate ?? 0,
      readiness,
      willingness,
      // Decision-support context for the interview drawer.
      lastActive: row?.lastActive ?? null,
      momentum: row?.momentum ?? null,
      openBlockers: row?.openBlockers ?? 0,
      signals: row?.signals ?? [],
      traits: { resilience, communication, consistency },
      suggestedStrengths
    };
  }

  /**
   * AI-draft the interview write-up (motivation + strengths) from the mentee's
   * REAL stats, so the mentor edits a grounded starting point instead of typing
   * "idk". Honest-by-construction: the prompt is fed only the computed numbers,
   * and we fall back to a rule-based draft if the model output can't be parsed.
   */
  async aiDraft(id, user = null, { activeClanId = null } = {}) {
    const candidate = await models.PromotionCandidate.findByPk(id);
    if (!candidate) throw new NotFoundError('Candidate not found');
    if (user) await this._assertCanAct(candidate, user, { activeClanId });
    const c = await this._enrich(candidate);

    const brief = [
      `Mentee: ${c.name}`,
      c.program ? `Program: ${c.program}` : null,
      `Progress through the program: ${c.absoluteProgress}%`,
      `On-time delivery: ${c.onTimeRate}%`,
      `Readiness score: ${c.readiness}/100; willingness score: ${c.willingness}/100`,
      `Working style — resilience ${c.traits.resilience}/100, communication ${c.traits.communication}/100, consistency ${c.traits.consistency}/100`,
      `Open blockers: ${c.openBlockers}; momentum: ${c.momentum || 'steady'}; last active: ${c.lastActive || 'unknown'}`,
      c.signals?.length ? `Signals: ${c.signals.join('; ')}` : null,
    ].filter(Boolean).join('\n');

    const system =
      'You are an experienced mentor drafting brief notes for a co-mentor promotion interview. ' +
      'Using ONLY the data provided (never invent facts), return STRICT JSON with exactly two keys: ' +
      '"motivation" (1-2 sentences on why this mentee is a strong candidate to help lead) and ' +
      '"strengths" (1-2 sentences naming concrete strengths grounded in the numbers). ' +
      'Warm, professional, specific. No markdown, no extra keys, JSON only.';
    const prompt = `Data:\n${brief}\n\nReturn the JSON now.`;

    let motivation = '';
    let strengths = '';
    try {
      const text = await this.constructor._groq().generateText({
        system, prompt, feature: 'summary', userId: candidate.nominatedBy, temperature: 0.5, maxTokens: 300
      });
      const match = String(text || '').match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        motivation = String(parsed.motivation || '').trim();
        strengths = String(parsed.strengths || '').trim();
      }
    } catch (e) {
      console.error('[promotion] AI draft failed, using fallback:', e.message);
    }

    // Rule-based fallback so the button always returns something useful.
    if (!motivation) {
      motivation = `${c.name.split(' ')[0]} is ${c.absoluteProgress}% through the program with ${c.onTimeRate}% on-time delivery` +
        `${c.openBlockers === 0 ? ' and no open blockers' : ''} — a dependable candidate ready to help guide others.`;
    }
    if (!strengths) {
      strengths = (c.suggestedStrengths || []).slice(0, 3).join('; ') || 'Consistent, reliable delivery.';
    }
    return { motivation, strengths };
  }

  static _groq() { return require('./groqService'); }

  /**
   * Tell every admin a candidate needs their attention. `kind`:
   *   'nominated' — a mentor just put someone forward (FYI / tracking)
   *   'awaiting'  — the mentor marked them ready; admin does the final promotion
   * Best-effort: never block the nomination/advance on a notification failure.
   */
  async _notifyAdmins(candidate, kind) {
    try {
      // The org-tier admins and the admins of THIS nomination's programme —
      // the person running the fellowship is the one who should hear, and the
      // admins of other programmes should not.
      const [programId] = await this._programIdsOf(candidate);
      const [mentee, admins] = await Promise.all([
        models.User.findByPk(candidate.menteeId, { attributes: ['firstName', 'lastName'] }),
        require('./workspaceRecipients').programAdmins(programId || null)
      ]);
      if (!admins.length) return;
      const who = mentee ? `${mentee.firstName} ${mentee.lastName}`.trim() : 'A mentee';
      const awaiting = kind === 'awaiting';
      // Distinct entity tag per kind so the actionable "awaiting" ping isn't
      // deduped away by the earlier "nominated" FYI (the orchestrator dedupes on
      // the payload's relatedEntityType+Id too), while re-saves of the same kind
      // stay collapsed.
      const entityType = awaiting ? 'promotion_awaiting' : 'promotion_nominated';
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.PROMOTION_NOMINATED,
        recipients: admins.map((a) => ({ userId: a.id })),
        payload: {
          title: awaiting ? 'Co-mentor promotion awaiting approval' : 'New co-mentor nomination',
          message: awaiting
            ? `${who} has been marked ready for promotion to co-mentor. Review and approve on the Promotions page.`
            : `${who} was nominated to become a co-mentor. Track them on the Promotions page.`,
          actionUrl: '/admin/promotions',
          actionLabel: 'Review promotions',
          relatedEntityType: entityType,
          relatedEntityId: candidate.id,
          emailSubject: awaiting ? `Pathment: ${who} is ready for co-mentor promotion` : `Pathment: ${who} nominated for co-mentor`,
          clanId: candidate.targetClanId || null,
        },
        dedupe: { relatedEntityType: entityType, relatedEntityId: candidate.id }
      });
    } catch (e) {
      console.error('[promotion] admin notify failed:', e.message);
    }
  }

  async _mentorMenteeIds(actorId, activeClanId = null) {
    let clanIds = await authzService.mentoredClanIds(actorId);
    if (activeClanId) {
      if (!clanIds.includes(activeClanId)) return [];
      clanIds = [activeClanId];
    }
    if (!clanIds.length) return [];
    const memberships = await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: clanIds }, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
      attributes: ['userId'], raw: true
    });
    return [...new Set(memberships.map((membership) => membership.userId))];
  }

  /**
   * The programmes a nomination belongs to. The clan it targets decides when
   * there is one (a co-mentor seat is a seat in a clan); otherwise the
   * programmes the mentee is enrolled or placed in.
   */
  async _programIdsOf(candidate) {
    if (candidate.targetClanId) {
      const clan = await models.Clan.findByPk(candidate.targetClanId, { attributes: ['programId'], paranoid: false });
      if (clan?.programId) return [clan.programId];
    }
    const [enrollments, memberships] = await Promise.all([
      models.Enrollment.findAll({ where: { menteeId: candidate.menteeId }, attributes: ['programId'], raw: true }),
      models.ClanMembership.findAll({
        where: { userId: candidate.menteeId, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
        include: [{ model: models.Clan, as: 'clan', attributes: ['programId'] }],
        attributes: ['clanId'],
      }),
    ]);
    return [...new Set([
      ...enrollments.map((e) => e.programId),
      ...memberships.map((m) => m.clan?.programId),
    ].filter(Boolean))];
  }

  /**
   * May `user` act on this nomination?
   *
   * In the admin portal: they must hold mentee.manage for a programme the
   * nomination belongs to — every programme for an org admin, their own for
   * a program_admin. In the mentor portal: the mentee must be one of theirs
   * (in the clan they have picked, when they have picked one). Before this,
   * advance/decline/promote/draft took a bare id from anyone who reached the
   * route, so any mentor could move anybody's nomination.
   */
  async _assertCanAct(candidate, user, { activeClanId = null } = {}) {
    if (await authzService.actsAsAdmin(user)) {
      const scope = await authzService.programsWhereCan(user, P.MENTEE_MANAGE);
      if (scope === null) return;
      const programs = await this._programIdsOf(candidate);
      if (programs.some((id) => scope.includes(id))) return;
      throw new ForbiddenError('This nomination belongs to a programme you do not run');
    }
    const allowed = await this._mentorMenteeIds(user.id, activeClanId);
    if (!allowed.includes(candidate.menteeId)) throw new NotFoundError('Candidate not found');
  }

  /**
   * Nominations a programme-scoped admin may see: those targeting a clan of
   * their programmes, and — when no clan was named — those whose mentee is
   * enrolled or placed in one of them. `null` = no narrowing.
   */
  async _whereForPrograms(programIds) {
    if (!programIds.length) return null;
    const clanIds = await authzService.clanIdsInPrograms(programIds);
    const [enrollments, memberships] = await Promise.all([
      models.Enrollment.findAll({ where: { programId: { [Op.in]: programIds } }, attributes: ['menteeId'], raw: true }),
      clanIds.length ? models.ClanMembership.findAll({
        where: { clanId: { [Op.in]: clanIds }, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
        attributes: ['userId'], raw: true,
      }) : [],
    ]);
    const menteeIds = [...new Set([...enrollments.map((e) => e.menteeId), ...memberships.map((m) => m.userId)].filter(Boolean))];
    const ors = [];
    if (clanIds.length) ors.push({ targetClanId: { [Op.in]: clanIds } });
    if (menteeIds.length) ors.push({ targetClanId: null, menteeId: { [Op.in]: menteeIds } });
    return ors.length ? { [Op.or]: ors } : null;
  }

  async list({ actorId, user = null, isAdmin, activeClanId = null }) {
    let where;
    if (isAdmin) {
      const scope = user ? await authzService.programsWhereCan(user, P.MENTEE_MANAGE) : null;
      if (scope === null) {
        where = {};
      } else {
        where = await this._whereForPrograms(scope);
        if (!where) return [];
      }
    } else {
      const menteeIds = await this._mentorMenteeIds(actorId, activeClanId);
      where = { menteeId: { [Op.in]: menteeIds.length ? menteeIds : [null] } };
    }
    const candidates = await models.PromotionCandidate.findAll({ where, order: [['created_at', 'DESC']] });
    return Promise.all(candidates.map((c) => this._enrich(c)));
  }

  async nominate(menteeId, mentorId, { isAdmin = false, activeClanId = null } = {}) {
    if (!menteeId) throw new ValidationError('menteeId is required');
    if (!isAdmin) {
      const allowed = await this._mentorMenteeIds(mentorId, activeClanId);
      if (!allowed.includes(menteeId)) throw new ValidationError('You can only nominate a mentee from the selected clan.');
    }
    const existing = await models.PromotionCandidate.findOne({
      where: { menteeId, stage: { [Op.ne]: 'promoted' } }
    });
    if (existing) throw new ConflictError('This mentee is already in the promotion pipeline');
    const candidate = await models.PromotionCandidate.create({
      menteeId,
      nominatedBy: mentorId,
      stage: 'nominated',
      // Record the clan the mentor nominated from so promote/seat never guess.
      targetClanId: activeClanId || null,
    });
    await this._notifyAdmins(candidate, 'nominated');
    return this._enrich(candidate);
  }

  async advance(id, data, user = null, { activeClanId = null } = {}) {
    const candidate = await models.PromotionCandidate.findByPk(id);
    if (!candidate) throw new NotFoundError('Candidate not found');
    if (user) await this._assertCanAct(candidate, user, { activeClanId });
    // Retargeting to a clan the caller does not run would move the
    // nomination out of their reach and into somebody else's programme.
    if (user && data.targetClanId && data.targetClanId !== candidate.targetClanId) {
      await this._assertClanInReach(data.targetClanId, user, { activeClanId });
    }
    const order = ['nominated', 'interview', 'approved', 'promoted', 'rejected'];
    const prevStage = candidate.stage;
    if (data.stage) {
      if (!order.includes(data.stage)) throw new ValidationError('Invalid stage');
      candidate.stage = data.stage;
    }
    ['motivation', 'strengths', 'availability', 'decisionNote', 'targetClanId'].forEach((k) => {
      if (data[k] !== undefined) candidate[k] = data[k];
    });
    await candidate.save();
    // Reaching "approved" = the mentor handed it to the admin → ping admins.
    if (candidate.stage === 'approved' && prevStage !== 'approved') {
      await this._notifyAdmins(candidate, 'awaiting');
    }
    return this._enrich(candidate);
  }

  /**
   * Tell the mentor who nominated how it ended. `kind`: 'promoted' | 'declined'.
   * Best-effort — never block the action on a notification failure.
   */
  async _notifyNominator(candidate, kind) {
    try {
      if (!candidate.nominatedBy) return;
      const mentee = await models.User.findByPk(candidate.menteeId, { attributes: ['firstName', 'lastName'] });
      const who = mentee ? `${mentee.firstName} ${mentee.lastName}`.trim() : 'Your nominee';
      const promoted = kind === 'promoted';
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.PROMOTION_NOMINATED,
        recipients: [{ userId: candidate.nominatedBy }],
        payload: {
          title: promoted ? 'Your nominee was promoted' : 'Nomination not approved',
          message: promoted
            ? `${who}, who you nominated, has been approved and promoted to co-mentor.`
            : `${who}'s promotion to co-mentor was not approved by an admin.${candidate.decisionNote ? ` Note: ${candidate.decisionNote}` : ''}`,
          actionUrl: '/mentor/promotions',
          actionLabel: 'View promotions',
          relatedEntityType: `promotion_result_${kind}`,
          relatedEntityId: candidate.id,
          emailSubject: promoted ? `Pathment: ${who} was promoted to co-mentor` : `Pathment: ${who}'s promotion wasn't approved`,
          clanId: candidate.targetClanId || null,
        },
        dedupe: { relatedEntityType: `promotion_result_${kind}`, relatedEntityId: candidate.id }
      });
    } catch (e) {
      console.error('[promotion] nominator notify failed:', e.message);
    }
  }

  /** Admin (or nominating mentor) declines a candidate — closes the pipeline entry. */
  async decline(id, { decisionNote } = {}, user = null) {
    const candidate = await models.PromotionCandidate.findByPk(id);
    if (!candidate) throw new NotFoundError('Candidate not found');
    if (user) await this._assertCanAct(candidate, user);
    candidate.stage = 'rejected';
    if (decisionNote !== undefined) candidate.decisionNote = decisionNote;
    await candidate.save();
    await this._notifyNominator(candidate, 'declined');
    return this._enrich(candidate);
  }

  /** Final promotion (admin): grant mentor capability + optional co_mentor clan role. */
  /**
   * The clan a co-mentor would be seated in must be one the caller runs: a
   * programme admin promotes into their own programmes' clans only.
   */
  async _assertClanInReach(clanId, user, { activeClanId = null } = {}) {
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'programId'] });
    if (!clan) throw new NotFoundError('Clan not found');
    if (await authzService.actsAsAdmin(user)) {
      if (await authzService.canInProgram(user, P.MENTEE_MANAGE, clan.programId)) return clan;
      throw new ForbiddenError('That clan belongs to a programme you do not run');
    }
    const mine = await authzService.mentoredClanIds(user.id);
    if (!mine.includes(clan.id) || (activeClanId && activeClanId !== clan.id)) {
      throw new ForbiddenError('You can only target a clan you mentor');
    }
    return clan;
  }

  async promote(id, { clanId } = {}, actor = null) {
    const candidate = await models.PromotionCandidate.findByPk(id);
    if (!candidate) throw new NotFoundError('Candidate not found');
    if (actor) {
      await this._assertCanAct(candidate, actor);
      const seat = clanId || candidate.targetClanId;
      if (seat) await this._assertClanInReach(seat, actor);
    }

    const user = await models.User.findByPk(candidate.menteeId);
    if (!user) throw new NotFoundError('User not found');
    await clanService.ensureCapability(user, 'mentor');

    const targetClan = clanId || candidate.targetClanId;
    if (targetClan) {
      await clanService.addMember(targetClan, { userId: candidate.menteeId, role: 'co_mentor' });
      candidate.targetClanId = targetClan;
    }

    candidate.stage = 'promoted';
    await candidate.save();

    // Tell the new co-mentor the good news.
    try {
      await notificationOrchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.PROMOTION_NOMINATED,
        recipients: [{ userId: candidate.menteeId }],
        payload: {
          title: 'You\'re now a co-mentor! 🎉',
          message: targetClan
            ? 'Congratulations — you\'ve been promoted to co-mentor and added to a clan team. Switch to the Mentor view to get started.'
            : 'Congratulations — you\'ve been promoted to co-mentor. Switch to the Mentor view to get started.',
          actionUrl: '/mentor/clan-team',
          actionLabel: 'Open Mentor view',
          relatedEntityType: 'promotion_candidate',
          relatedEntityId: candidate.id,
          emailSubject: 'Pathment: you\'ve been promoted to co-mentor',
          clanId: targetClan || candidate.targetClanId || null,
        },
        dedupe: { relatedEntityType: 'promotion_done', relatedEntityId: candidate.id }
      });
    } catch (e) {
      console.error('[promotion] promote notify failed:', e.message);
    }

    // Tell the mentor who nominated them, too.
    await this._notifyNominator(candidate, 'promoted');

    return this._enrich(candidate);
  }
}

module.exports = new PromotionService();
