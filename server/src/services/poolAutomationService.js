/**
 * poolAutomationService — the hands-off path from intake link to clan.
 *
 *   apply via link ──► auto-added to the selection pool (pool opts in per cohort)
 *        │
 *   assessment in ──► Pathment AI sets their level ──► pool member's level follows
 *        │                                                   │
 *        │                         level-targeted work (Edorax guided labs) is
 *        │                         handed out — and swapped when the level changes
 *        │
 *   Edorax sync (every 15 min) ──► progress ≥ the pool's threshold (e.g. 80%)
 *        │                         ──► auto-selected, candidate + admins told
 *        │
 *   Selection tab ──► level-aware clan suggestion, one click to place
 *
 * Each step is one method here and each is called from the place where its
 * trigger already happens (intake submit, assessment submit, admin level edit,
 * course sync). Every entry point is best-effort: automation must never fail an
 * applicant's request or the Edorax sync, so callers use `safely()`.
 *
 * Who acts: there is no human in an automatic step, so audits and invitations
 * are attributed to the pool's creator — a real admin, and the person who
 * switched the automation on.
 */
const { Op } = require('sequelize');
const crypto = require('crypto');
const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const logger = require('../utils/logger');

const OPEN_TASK = ['assigned', 'not_started', 'in_progress', 'revision_needed'];
const LIVE_POOL = (where = {}) => ({ ...where, status: { [Op.ne]: 'closed' }, archivedAt: null });

/** Run an automation step without ever letting it break the caller. */
function safely(label, fn) {
  return Promise.resolve()
    .then(fn)
    .catch((error) => logger.warn(`[pool-automation] ${label} failed`, { message: error.message }));
}

class PoolAutomationService {
  constructor() { this.safely = safely; }

  _systemActor(pool) {
    if (!pool.createdById) throw new ValidationError(`${pool.name} has no creator to act as for automatic steps`);
    return { id: pool.createdById };
  }

  // ── 1. intake → pool ─────────────────────────────────────────────────────

  /** Pools that take this cohort's applicants automatically. */
  async poolsForCohort(cohortId) {
    if (!cohortId) return [];
    const pools = await models.CandidatePool.findAll({ where: LIVE_POOL() });
    return pools.filter((p) => (p.settings?.autoAddFromCohortIds || []).includes(cohortId));
  }

  /**
   * A new (or updated) application lands in every pool that opted in to its
   * cohort. Idempotent: someone already in a pool is skipped by importMembers.
   */
  async onApplication(application) {
    // Nobody joins a round before somebody has said yes. This used to run on
    // every application, so an applicant still reading "under review" was
    // invited by email and handed a level's work within seconds of applying.
    if (application.status !== 'accepted') return;
    const pools = await this.poolsForCohort(application.cohortId);
    for (const pool of pools) {
      // eslint-disable-next-line no-await-in-loop
      await safely(`auto-add to pool ${pool.id}`, () => require('./poolMemberService').importMembers(pool.id, [{
        email: application.email,
        firstName: application.firstName,
        lastName: application.lastName,
        applicationId: application.id,
        level: application.level || null,
      }], this._systemActor(pool), { source: 'application' }));
    }
  }

  /**
   * Turning auto-add on for a cohort also brings in everyone who already
   * applied, so the switch means "this cohort's applicants are in the pool",
   * not "only the ones after now".
   */
  async backfillCohort(pool, cohortId) {
    // Accepted only, for the same reason as `onApplication`: attaching an
    // intake must not sweep in everybody who has merely applied to it.
    const applications = await models.Application.findAll({
      where: { cohortId, status: 'accepted' },
      attributes: ['id', 'email', 'firstName', 'lastName', 'level'],
    });
    if (!applications.length) return { added: 0 };
    const out = await require('./poolMemberService').importMembers(pool.id, applications.map((a) => ({
      email: a.email, firstName: a.firstName, lastName: a.lastName, applicationId: a.id, level: a.level || null,
    })), this._systemActor(pool), { source: 'application' });
    return out.summary;
  }

  // ── 2. AI level ──────────────────────────────────────────────────────────

  /**
   * Pathment AI decides the level once there is evidence to decide on (the
   * intake answers, plus the assessment when there is one) and it becomes the
   * applicant's level. The evidence and the applicant's own pick are kept on
   * the application, so an admin can see why and change it.
   */
  async autoLevel(applicationId, { force = false } = {}) {
    const levelRecommendationService = require('./levelRecommendationService');
    if (!force) {
      const app = await models.Application.findByPk(applicationId);
      const rules = app ? await levelRecommendationService.getRules(app.cohortId) : null;
      // The intake's switch: off, nothing reviews on its own.
      if (!rules || rules.autoReview === false) return { applicationId, recommended: false, reason: 'auto_review_off' };
      /*
       * Nothing new to judge → leave their level where it is. This path runs
       * again on every re-save of the form and every assessment revision, and
       * a second verdict on identical evidence is not a better one: it moves
       * the candidate's level, cancels the work aimed at the old one, hands out
       * the new one's and emails them about it. An admin asking for a review
       * (force) is never short-circuited.
       */
      const fingerprint = await levelRecommendationService.evidenceFingerprint(app);
      if (app.levelEvidence?.fingerprint && app.levelEvidence.fingerprint === fingerprint) {
        return { applicationId, recommended: false, reason: 'nothing_new_to_review', recommendedLevel: app.recommendedLevel || null };
      }
    }
    const result = await levelRecommendationService.recommendForApplication(applicationId, null);
    if (!result?.recommended || !result.recommendedLevel) return result;
    const application = await models.Application.findByPk(applicationId);
    if (application) {
      /*
       * A level both sides arrived at independently needs no adjudication.
       *
       * When the review lands on the same level the applicant chose for
       * themselves, two judgements already agree — there is nothing for a
       * human to weigh, and queueing it only means somebody clicking to agree
       * with an agreement. So it confirms itself, with no confirming user on
       * it, which is how an auto-confirmation is told from a human one.
       *
       * A DISAGREEMENT is exactly the case a human should see, and it waits.
       */
      const agreed = result.recommendedLevel === (application.selfSelectedLevel || application.level || null);
      const patch = { levelSource: 'ai' };
      if (application.level !== result.recommendedLevel) patch.level = result.recommendedLevel;
      if (agreed && !application.levelConfirmedAt) {
        patch.levelConfirmedAt = new Date();
        patch.levelConfirmedBy = null;
      } else if (!agreed) {
        patch.levelConfirmedAt = null;
      }
      await application.update(patch);
    }
    await this.syncLevelFromApplication(applicationId);
    return result;
  }

  /**
   * The whole hands-off path for one applicant, IN ORDER:
   *   1. Pathment AI reviews them and sets their level (when the intake's
   *      switch is on and there is evidence to judge — not while an
   *      assessment they still have to sit is pending),
   *   2. they join every selection pool attached to the intake, at THAT level,
   *   3. any pool member they already were follows the level, and their
   *      level-specific work is swapped to match.
   * These used to run side by side, so a candidate could reach the pool with
   * the level they picked themselves before the review had decided theirs,
   * and be handed the wrong level's work.
   */
  async processApplication(applicationId, { review = true } = {}) {
    if (review) await safely('AI review', () => this.autoLevel(applicationId));
    const application = await models.Application.findByPk(applicationId);
    // Removed from the intake: it must not find its way back into a pool.
    if (!application || application.status === 'removed') return;
    await safely('add to attached pools', () => this.onApplication(application));
    await safely('pool level follows', () => this.syncLevelFromApplication(applicationId));
    // The selection round the intake feeds, if the level has been settled.
    await safely('place into the attached round', () => this.placeIntoPoolClan(applicationId));
  }

  /**
   * An accepted applicant joins the selection round their intake feeds, at the
   * level they hold, with that level's work.
   *
   * ACCEPTANCE is the only gate. It is a human looking at the applicant and
   * their level and saying yes, and `acceptApplication` records it as the
   * level being confirmed. Placement used to demand a separate confirmation as
   * well, so an applicant accepted while the review disagreed with their own
   * pick was never placed, and nothing ever came back for them. With no level
   * at all they are placed with no work; it arrives when a level is set
   * (`afterLevelSettled`).
   *
   * This is also the REPAIR path: it finishes whatever an earlier step left
   * half-done (a membership with no level, no selection record or no work,
   * which registering with the round on the invitation used to leave), so
   * every caller can simply run it again.
   *
   * Safe to replay: one membership per person per clan, and the level's work
   * skips anything already held, so a retry doubles neither roster nor email.
   */
  async placeIntoPoolClan(applicationId) {
    const application = await models.Application.findByPk(applicationId);
    if (!application) return { placed: false, reason: 'no_application' };
    if (['withdrawn', 'removed', 'rejected'].includes(application.status)) {
      return { placed: false, reason: application.status };
    }
    if (application.status !== 'accepted') return { placed: false, reason: 'not_accepted' };

    const cohort = await models.Cohort.findByPk(application.cohortId, { attributes: ['id', 'poolClanId'] });
    if (!cohort?.poolClanId) return { placed: false, reason: 'no_round_attached' };

    // The admin put them straight into a clan when accepting: that is their
    // place, and the round is not a second one on top of it.
    if (application.inviteId) {
      const invite = await models.RegistrationInvite.findByPk(application.inviteId, { attributes: ['id', 'clanId'] });
      if (invite?.clanId && invite.clanId !== cohort.poolClanId) return { placed: false, reason: 'placed_in_a_clan' };
    }

    // They need an account before they can be a member of anything. An
    // applicant who has not registered yet is placed when they do.
    const user = application.userId
      ? await models.User.findByPk(application.userId, { attributes: ['id'] })
      : await models.User.findOne({ where: { email: (application.email || '').trim().toLowerCase() }, attributes: ['id'] });
    if (!user) return { placed: false, reason: 'no_account_yet' };

    const clan = await models.Clan.findByPk(cohort.poolClanId, { attributes: ['id', 'kind'] });
    if (!clan) return { placed: false, reason: 'round_missing' };

    const level = application.level || null;
    const poolClanService = require('./poolClanService');
    const existing = await models.ClanMembership.findOne({
      where: { clanId: clan.id, userId: user.id, role: 'mentee' },
    });
    let reason = 'joined';
    if (!existing) {
      // Joining runs the round's own after-join step: selection record + work.
      await require('./clanService').addMember(clan.id, { userId: user.id, role: 'mentee', level }, null);
    } else {
      // Taken out of the round by an admin (or moved on to a clan): a replayed
      // placement must not quietly put them back.
      if (!['active', 'paused'].includes(existing.status)) return { placed: false, reason: 'left_the_round' };
      const record = await models.PoolMember.findOne({ where: { clanId: clan.id, userId: user.id }, attributes: ['id', 'decision'] });
      if (record?.decision) return { placed: true, reason: 'already_decided', clanId: clan.id };
      // A level on the application wins; an empty one never wipes a level an
      // admin set in the round. A changed level hands out the new level's work.
      if (level && (existing.level || null) !== level) {
        await poolClanService.setMemberLevel(clan.id, user.id, level, null);
      }
      /*
       * No selection record = a bare membership that never went through the
       * join step: give it the record and its level's work now. One that HAS a
       * record already went through it, and its work is left alone — handing
       * it out again would undo work an admin took back (a cancelled task is
       * not "held", so assignLevelWork would re-issue it).
       */
      if (!record) await poolClanService.afterJoin(clan.id, user.id);
      reason = 'already_a_member';
    }
    // The selection record was opened by the join; this is where it came from.
    await poolClanService.linkApplication(clan.id, user.id, application.id);
    if (!application.userId) await application.update({ userId: user.id });
    return { placed: true, reason, clanId: clan.id, level };
  }

  /**
   * A human has just settled this applicant's level.
   *
   * Two things follow: anywhere they already sit re-aims its work at the new
   * level, and — if they have been accepted and were only waiting on a level —
   * the round their intake feeds takes them now.
   */
  async afterLevelSettled(applicationId) {
    await safely('level follows', () => this.syncLevelFromApplication(applicationId));
    return safely('place once the level is settled', () => this.placeIntoPoolClan(applicationId));
  }

  /**
   * Place every accepted applicant for this account into the round its intake
   * feeds.
   *
   * Acceptance comes first and the account second — being accepted is what
   * emails them the invitation — so placement has to catch up at the moment
   * the account appears rather than at the moment the decision was made.
   */
  async placeAcceptedForUser(userId) {
    const user = await models.User.findByPk(userId, { attributes: ['id', 'email'] });
    if (!user?.email) return { placed: 0 };
    const applications = await models.Application.findAll({
      where: { email: user.email.trim().toLowerCase(), status: 'accepted' },
      attributes: ['id'],
    });
    return this._placeEach(applications);
  }

  /**
   * Place everyone this intake has already accepted into the round it feeds.
   *
   * Run when a round is attached, so attaching means "this intake's accepted
   * applicants are in the round", not "only the ones accepted from now on".
   * It is also the repair for anybody an earlier version left behind.
   */
  async placeAcceptedForCohort(cohortId) {
    const applications = await models.Application.findAll({
      where: { cohortId, status: 'accepted' },
      attributes: ['id'],
    });
    return this._placeEach(applications);
  }

  /** Place each of these applications; one bad row never stops the rest. */
  async _placeEach(applications) {
    let placed = 0;
    for (const application of applications) {
      // eslint-disable-next-line no-await-in-loop
      const out = await safely('place an accepted applicant', () => this.placeIntoPoolClan(application.id));
      if (out?.placed) placed += 1;
    }
    return { placed, considered: applications.length };
  }

  /**
   * The application's level → every undecided selection record made from it,
   * with the work re-aimed to match. There are two shapes of record: an old
   * pool's (`poolId`) and a round's (`clanId`, where the level lives on the
   * round membership). Reading a round's record as a pool's is what crashed
   * here, so a level changed after somebody joined a round never reached them.
   */
  async syncLevelFromApplication(applicationId) {
    const application = await models.Application.findByPk(applicationId, { attributes: ['id', 'level'] });
    if (!application) return;
    const level = application.level || null;
    const members = await models.PoolMember.findAll({ where: { applicationId, decision: null } });
    for (const member of members) {
      if ((member.level || null) === level) continue;
      if (member.poolId) {
        // eslint-disable-next-line no-await-in-loop
        await this.setMemberLevel(member, level, null);
      } else if (member.clanId && member.userId && level) {
        // eslint-disable-next-line no-await-in-loop
        await safely('round level follows', () => require('./poolClanService').setMemberLevel(member.clanId, member.userId, level, null));
      }
    }
  }

  // ── 3. level → the right work (guided labs) ──────────────────────────────

  /**
   * Change a candidate's level and swap their level-specific work to match:
   * open work aimed at other levels is cancelled (its Edorax seat released),
   * and the work for the new level is handed out. Finished work is never
   * touched — it is a record of what they did.
   */
  async setMemberLevel(memberOrId, level, actor) {
    const member = typeof memberOrId === 'object' ? memberOrId
      : await models.PoolMember.findByPk(memberOrId);
    if (!member) throw new NotFoundError('Candidate not found');
    const poolService = require('./poolService');
    const pool = await poolService.getPool(member.poolId);
    const next = level ? String(level).trim() : null;
    if (next) {
      const known = await poolService.levelsFor(pool, [member]);
      if (known.length && !known.some((l) => l.key === next)) throw new ValidationError('Choose one of this round\'s levels');
    }
    const before = member.level || null;
    if (before === next) return { member, cancelled: 0, assigned: 0 };
    await member.update({ level: next });

    let cancelled = 0;
    let assigned = 0;
    if (member.userId && !member.decision) {
      const items = poolService.workItems(pool).filter((w) => !w.cancelledAt);
      /*
       * Only work aimed at a DIFFERENT level is taken back. Work nobody has
       * aimed yet does not reach new candidates any more, but it is not "the
       * wrong level" either — cancelling it here would pull a course someone
       * is part-way through and hand its provider seat back.
       */
      const offLevel = items.filter((w) => poolService.aimedElsewhere(w, member));
      if (offLevel.length) {
        const TaskModel = models.AssignedTask.scope('withPoolWork');
        const tasks = await TaskModel.findAll({
          where: { poolMemberId: member.id, status: { [Op.in]: OPEN_TASK }, roadmapTaskId: { [Op.in]: offLevel.map((w) => w.roadmapTaskId) } },
        });
        const courseService = require('./courseService');
        for (const task of tasks) {
          // eslint-disable-next-line no-await-in-loop
          await safely('release course seat', () => courseService.cancelForTask(task));
          // eslint-disable-next-line no-await-in-loop
          await task.update({
            status: 'cancelled', cancelledAt: new Date(), cancelledBy: actor?.id || pool.createdById,
            cancellationReason: `Level changed to ${next || 'none'}`,
          });
          cancelled += 1;
        }
      }
      const results = await require('./poolTaskService').assignAllToMember(member.id, { actorId: actor?.id || null });
      assigned = results.filter((r) => r.result === 'assigned').length;
    }
    await poolService.audit(pool.id, actor?.id || pool.createdById, 'POOL_MEMBER_LEVEL_CHANGED',
      { memberId: member.id, level: next, cancelled, assigned, automatic: !actor }, { level: before });
    return { member, cancelled, assigned };
  }

  // ── 4. progress → selected ───────────────────────────────────────────────

  /**
   * A candidate's Edorax progress: the average across their live course work
   * (guided labs) aimed at them. null when they have none.
   */
  async courseProgress(member) {
    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { poolMemberId: member.id, status: { [Op.ne]: 'cancelled' } },
      attributes: ['id'],
    });
    if (!tasks.length) return null;
    const rows = await models.CourseEnrollment.findAll({
      where: { assignedTaskId: { [Op.in]: tasks.map((t) => t.id) }, lifecycle: { [Op.ne]: 'CANCELLED' } },
      attributes: ['overallProgress', 'progressStatus'],
    });
    if (!rows.length) return null;
    const pct = rows.map((r) => (r.progressStatus === 'COMPLETED' ? 100 : Number(r.overallProgress) || 0));
    return Math.round(pct.reduce((s, n) => s + n, 0) / pct.length);
  }

  /**
   * The pool's threshold reached → selected, without anyone pressing a
   * button. Undecided candidates only; an admin's decision is never
   * overwritten, and they can still change this one.
   */
  async checkAutoSelect(memberId) {
    const member = await models.PoolMember.findByPk(memberId, { include: [{ model: models.CandidatePool, as: 'pool' }] });
    const pool = member?.pool;
    const threshold = Number(pool?.settings?.autoSelectAtProgress);
    if (!member || !pool || !threshold || member.decision || member.placedAt) return null;
    if (pool.status === 'closed' || pool.archivedAt) return null;
    const progress = await this.courseProgress(member);
    if (progress == null || progress < threshold) return { progress, selected: false };

    // Conditional on still being undecided: two syncs racing select once.
    const [updated] = await models.PoolMember.update({
      decision: 'selected',
      decisionReason: `Reached ${progress}% on their Edorax work (threshold ${threshold}%)`,
      decidedById: null,
      decidedAt: new Date(),
      placement: { status: 'pending', targetClanId: member.placement?.targetClanId || null },
    }, { where: { id: member.id, decision: null, placedAt: null } });
    if (updated !== 1) return { progress, selected: false };

    const poolService = require('./poolService');
    const scoring = require('./poolScoringService');
    await poolService.audit(pool.id, pool.createdById, 'POOL_AUTO_SELECTED', { memberId: member.id, progress, threshold });
    await scoring._notifyOutcomes(pool, { selected: [member.id] });
    const name = models.PoolMember.displayName ? models.PoolMember.displayName(member) : member.email;
    await scoring._notifyOperators(pool, {
      title: `${name} reached ${progress}% and was selected`,
      message: `They passed the ${threshold}% Edorax threshold in ${pool.name}. A clan is suggested on the Selection tab — one click to place.`,
      relatedEntityId: crypto.randomUUID(),
      dedupeType: 'pool_auto_selected',
      tab: 'selection',
    });
    return { progress, selected: true };
  }

  // ── 5. selected → the clan's mentors hear ────────────────────────────────

  /**
   * Tell the mentors of the clan each newly selected candidate is suggested
   * for, so they can get ready before the placement lands. One message per
   * clan per batch, naming who is coming. Uses the same suggestion the admin
   * sees on the Selection tab; a candidate with no suggestible clan is skipped
   * (the admins already hear about that through the placement flow).
   */
  async notifyIncomingMentors(pool, memberIds = []) {
    if (!memberIds.length) return { notified: 0 };
    const preview = await require('./poolPlacementService').preview(pool.id);
    const byClan = new Map();
    for (const row of preview.rows) {
      if (!memberIds.includes(row.memberId) || !row.proposedClanId) continue;
      const list = byClan.get(row.proposedClanId) || { name: row.proposedClanName, people: [] };
      list.people.push(row.name);
      byClan.set(row.proposedClanId, list);
    }
    if (!byClan.size) return { notified: 0 };

    const mentors = await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: [...byClan.keys()] }, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: 'active' },
      attributes: ['clanId', 'userId'], raw: true,
    });
    const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
    const orchestrator = require('./notificationOrchestrator');
    let notified = 0;
    for (const [clanId, { name, people }] of byClan) {
      const recipients = [...new Set(mentors.filter((m) => m.clanId === clanId).map((m) => m.userId))];
      if (!recipients.length) continue;
      const who = people.length <= 3 ? people.join(', ') : `${people.slice(0, 3).join(', ')} and ${people.length - 3} more`;
      // eslint-disable-next-line no-await-in-loop
      await orchestrator.dispatch({
        eventKey: NOTIFICATION_EVENTS.POOL_INCOMING_MENTEES,
        recipients: recipients.map((userId) => ({ userId })),
        payload: {
          title: people.length === 1 ? `${people[0]} is headed to ${name}` : `${people.length} new mentees headed to ${name}`,
          message: `${who} ${people.length === 1 ? 'was' : 'were'} selected in ${pool.name} and ${people.length === 1 ? 'is' : 'are'} suggested for your clan. You'll be notified again once they're placed.`,
          actionUrl: '/mentor/dashboard',
          actionLabel: 'Open my dashboard',
          emailSubject: people.length === 1 ? `${people[0]} is joining ${name} soon` : `${people.length} new mentees are joining ${name} soon`,
          relatedEntityType: 'pool_incoming_mentees',
          relatedEntityId: crypto.randomUUID(),
        },
      }).catch((e) => logger.warn('[pool-automation] mentor notice failed', { message: e.message }));
      notified += recipients.length;
    }
    return { notified };
  }

  /** Re-check every undecided candidate in a pool (when the threshold is switched on or changed). */
  async checkPool(poolId) {
    const members = await models.PoolMember.findAll({ where: { poolId, decision: null, placedAt: null, userId: { [Op.ne]: null } }, attributes: ['id'] });
    let selected = 0;
    for (const m of members) {
      // eslint-disable-next-line no-await-in-loop
      const r = await this.checkAutoSelect(m.id).catch(() => null);
      if (r?.selected) selected += 1;
    }
    return { checked: members.length, selected };
  }
}

module.exports = new PoolAutomationService();
