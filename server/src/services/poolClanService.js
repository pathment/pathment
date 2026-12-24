/**
 * poolClanService — a selection round's own half of being a clan.
 *
 * A round (`clans.kind = 'pool'`) is a clan in every way that matters: it has
 * mentors, members, work, review and a group chat, all of which it inherits
 * rather than reimplements. This file holds the one thing an ordinary clan has
 * no use for — **work chosen by the level each member arrived at**.
 *
 * The rule, and the reason for it:
 *
 *   a member gets the work for THEIR level, and nothing else. A member with no
 *   level, or a level this round has no rule for, gets nothing at all — and is
 *   told nothing.
 *
 * That last clause is the whole point. The round this replaces decided who got
 * a piece of work by looking at a list of levels on the work itself, where an
 * empty list meant "everyone" — so work nobody had aimed went to every
 * candidate, and three level-named courses were mailed to people who should
 * have had one. Here the question is asked the other way round: a level either
 * has a rule or it does not, and no rule means no work.
 *
 * Deadlines come from the step's own `dueOffsetDays`, counted from the moment
 * the member joined. "Two weeks for this" therefore means two weeks from THEIR
 * start, not from a date fixed when the round was written — which is what the
 * round needs, because candidates arrive one at a time.
 */
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { isPoolClan } = require('../config/clanKinds');
const { createAuditLog } = require('../utils/auditContext');
const { TASK_POINTS_BY_DIFFICULTY } = require('../config/points');
const logger = require('../utils/logger');

const OPEN_OR_DONE = ['assigned', 'not_started', 'in_progress', 'revision_needed', 'submitted', 'completed'];
const MAX_WORK_POINTS = 1000;
const MENTOR_CLAN_ROLES = ['lead_mentor', 'co_mentor', 'core_team'];
// A sane ceiling on a single bulk extension: a typo of 3000 should not push
// every deadline in a round eight years out.
const MAX_EXTENSION_DAYS = 180;
// What a round proposes when nobody has said otherwise: one place, no
// waitlist. A quota is always a number, so a shortlist can always be drawn.
const SELECTION_DEFAULTS = Object.freeze({ quota: 1, waitlistSize: 0, qualificationDueAt: null });

/**
 * What a level's work can be. Each lives on a roadmap step, so it has to be
 * something a step can carry by itself — a quiz, an interview, a course or a
 * group discussion each need a kit, a seat or a group set up per assignment.
 */
/** A stored percentage, as a whole number 0-100 (0 when unset or nonsense). */
const pct = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : 0;
};

const LEVEL_WORK_TYPES = ['assignment', 'project', 'reading', 'video', 'open_source', 'talk', 'practical', 'exercise', 'course'];

class PoolClanService {
  /**
   * Open a selection round: a clan of kind 'pool'.
   *
   * It goes through the ordinary clan path, so it gets its organisation's clan
   * limit, its lead mentor's membership and everything else a clan has. The
   * only round-specific parts are the kind and, optionally, the intake it
   * feeds.
   */
  async createRound({ programId, name, description = null, leadMentorId = null, cohortId = null, levels = [] }, actor) {
    const clanService = require('./clanService');
    const clan = await clanService.createClan(
      { programId, name, description, leadMentorId, levels, kind: 'pool' },
      actor?.id || null,
      { actor },
    );
    if (cohortId) await this.attachToIntake(clan.id, cohortId, actor);
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_CREATED',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { name, programId, cohortId },
    }).catch(() => {});
    return clan;
  }

  /**
   * Point an intake at this round, or take the round off the one it is on.
   *
   * The link lives on the COHORT (`cohorts.pool_clan_id`), so one intake feeds
   * at most one round — which is the shape that stopped the levels going
   * missing, when the attachment used to hide in the round's settings JSON.
   */
  async attachToIntake(clanId, cohortId, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round is fed by an intake');

    // Whatever intake pointed here before stops doing so: one round per intake,
    // and a round that moved must not still be fed by the old one.
    const previous = await models.Cohort.findAll({ where: { poolClanId: clan.id }, attributes: ['id'] });
    for (const row of previous) {
      if (row.id !== cohortId) await models.Cohort.update({ poolClanId: null }, { where: { id: row.id } });
    }
    if (!cohortId) return { attached: null };

    // organizationId is read with it deliberately: saving a row loaded without
    // it reads as a change of workspace ownership to the scoping hook.
    const cohort = await models.Cohort.findByPk(cohortId, {
      attributes: ['id', 'organizationId', 'programId', 'name', 'poolClanId'],
    });
    if (!cohort) throw new NotFoundError('Intake not found');
    if (cohort.programId !== clan.programId) throw new ValidationError('That intake belongs to another programme');
    await cohort.update({ poolClanId: clan.id });
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_INTAKE_ATTACHED',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { cohortId: cohort.id, cohortName: cohort.name },
    }).catch(() => {});
    /*
     * Everyone the intake has already accepted joins now, at their level. It
     * used to take only people accepted after this moment, so attaching a round
     * to a running intake left its accepted applicants outside it for good.
     * Attaching the same intake again is safe, and it is the way to sweep up
     * anybody left behind.
     */
    const automation = require('./poolAutomationService');
    const placement = await automation.safely(
      `place intake ${cohort.id}'s accepted applicants`,
      () => automation.placeAcceptedForCohort(cohort.id),
    );
    return { attached: { id: cohort.id, name: cohort.name }, placed: placement?.placed || 0 };
  }

  /** The rules as stored, cleaned of anything malformed. */
  levelRules(clan) {
    const raw = Array.isArray(clan?.levelRules) ? clan.levelRules : [];
    return raw
      .filter((r) => r && r.level && r.roadmapId)
      .map((r) => ({
        level: String(r.level).trim().slice(0, 40),
        roadmapId: String(r.roadmapId),
        stepIndexes: Array.isArray(r.stepIndexes) && r.stepIndexes.length
          ? [...new Set(r.stepIndexes.map(Number).filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b)
          : null,
        // The round's own roadmap for this level (custom work typed here), as
        // opposed to steps picked from a programme roadmap somebody else owns.
        own: r.own === true,
        // Course steps on the round's own roadmap: step id → Edorax course id.
        // A roadmap step cannot carry a course, so the rule does.
        ...(r.courses && typeof r.courses === 'object' && !Array.isArray(r.courses) ? { courses: r.courses } : {}),
      }));
  }

  /** Every course step this round sets, across its levels: step id → course id. */
  _courseMap(clan) {
    const out = {};
    for (const rule of this.levelRules(clan)) Object.assign(out, rule.courses || {});
    return out;
  }

  /**
   * Enrol one candidate on Edorax for the course steps they were just given.
   *
   * The task exists first (it is what Edorax's enrolment points at); when the
   * enrolment is refused — no seats, Edorax down — the task is cancelled, so a
   * later pass (their level being set again, the work being re-added) tries
   * again rather than leaving a course with nobody enrolled on it.
   */
  async _enrollCourses(clan, userId, stepIds) {
    const map = this._courseMap(clan);
    const wanted = stepIds.filter((id) => map[id]);
    if (!wanted.length) return { enrolled: 0, failed: [] };
    const courseService = require('./courseService');
    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { clanId: clan.id, menteeId: userId, roadmapTaskId: { [Op.in]: wanted }, status: { [Op.ne]: 'cancelled' } },
    });
    const prepared = new Map();
    let enrolled = 0;
    const failed = [];
    for (const task of tasks) {
      // eslint-disable-next-line no-await-in-loop
      if (await models.CourseEnrollment.findOne({ where: { assignedTaskId: task.id }, attributes: ['id'] })) continue;
      const courseId = map[task.roadmapTaskId];
      try {
        if (!prepared.has(courseId)) {
          // eslint-disable-next-line no-await-in-loop
          prepared.set(courseId, await courseService.prepare(courseId, { checkSeats: false }));
        }
        // eslint-disable-next-line no-await-in-loop
        await courseService.enrollForTask(task, prepared.get(courseId));
        enrolled += 1;
      } catch (error) {
        logger.warn('[round] could not enrol a candidate on a course', { clanId: clan.id, userId, courseId, message: error.message });
        // eslint-disable-next-line no-await-in-loop
        await task.update({ status: 'cancelled' }).catch(() => {});
        failed.push({ stepId: task.roadmapTaskId, reason: error.message });
      }
    }
    return { enrolled, failed };
  }

  /** The first rule for one level, or null when the round has nothing for it. */
  ruleFor(clan, level) {
    if (!level) return null;
    return this.levelRules(clan).find((r) => r.level === level) || null;
  }

  /**
   * Every rule for one level.
   *
   * A level can be set several pieces of work: steps picked from one or more
   * roadmaps, plus work typed for the round. Each source is its own rule, so
   * picking steps from a programme roadmap points at that roadmap rather than
   * copying it — the steps a candidate holds and the steps they are scored on
   * stay the same rows.
   */
  rulesFor(clan, level) {
    if (!level) return [];
    return this.levelRules(clan).filter((r) => r.level === level);
  }

  /**
   * Replace a round's level rules.
   *
   * Validates every roadmap exists up front, so a typo cannot leave a level
   * pointing at nothing — which would read, silently, as "this level gets no
   * work" and be indistinguishable from meaning it.
   */
  async setLevelRules(clanId, rules, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) {
      throw new ValidationError('Only a selection round sets work by level');
    }
    if (!Array.isArray(rules)) throw new ValidationError('Level rules must be a list');

    const clean = [];
    const seen = new Set();
    for (const raw of rules) {
      const level = raw?.level ? String(raw.level).trim() : '';
      if (!level) throw new ValidationError('Every rule needs a level');
      if (!raw.roadmapId) throw new ValidationError(`Choose the work for ${level}`);
      const key = `${level}|${raw.roadmapId}`;
      if (seen.has(key)) throw new ValidationError(`${level} is given the same roadmap twice`);
      seen.add(key);
      const roadmap = await models.Roadmap.findByPk(raw.roadmapId, { attributes: ['id'] });
      if (!roadmap) throw new ValidationError(`The work chosen for ${level} no longer exists`);
      clean.push({
        level: level.slice(0, 40),
        roadmapId: roadmap.id,
        stepIndexes: Array.isArray(raw.stepIndexes) && raw.stepIndexes.length ? raw.stepIndexes : null,
        ...(raw.own === true ? { own: true } : {}),
        ...(raw.courses && typeof raw.courses === 'object' && !Array.isArray(raw.courses) ? { courses: raw.courses } : {}),
      });
    }

    const before = this.levelRules(clan);
    await clan.update({ levelRules: clean });
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_LEVEL_RULES_SET',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { rules: clean },
      oldValues: { rules: before },
    }).catch(() => {});
    return this.levelRules(await clan.reload());
  }

  /**
   * The steps one level is set to do: the rule, the roadmap's steps, and which
   * of them this rule chose. One answer for both callers — handing the work
   * out and scoring it must agree on what the work IS.
   */
  async stepsFor(clan, level) {
    const out = [];
    for (const rule of this.rulesFor(clan, level)) {
      // eslint-disable-next-line no-await-in-loop
      out.push(await this.stepsOfRule(rule));
    }
    return out;
  }

  /** One rule's roadmap steps, and which of them it chose. */
  async stepsOfRule(rule) {
    const linearRoadmapService = require('./linearRoadmapService');
    const steps = await linearRoadmapService.getSteps(rule.roadmapId);
    if (!steps.length) return { rule, steps, wanted: [] };
    const wanted = rule.stepIndexes && rule.stepIndexes.length
      ? rule.stepIndexes.filter((i) => i < steps.length)
      : steps.map((_, i) => i);
    return { rule, steps, wanted };
  }

  /** This round's points curve, with any gap filled from the standard one. */
  difficultyPoints(clan) {
    return {
      ...TASK_POINTS_BY_DIFFICULTY,
      ...(clan?.selectionSettings?.scoringPolicy?.difficultyPoints || {}),
    };
  }

  /**
   * What one step is worth here: its difficulty, through this round's curve.
   *
   * Deliberately NOT `pointsBase`. That is the gamification number for
   * programme work and it defaults to 10 on every roadmap step, so preferring
   * it would mean every piece of work in every round scored the same and the
   * round's curve was never consulted — a setting that silently did nothing.
   * Difficulty is the thing an author actually chooses per step.
   */
  pointsOf(clan, step) {
    return this.difficultyPoints(clan)[String(step?.difficulty || 'medium').toLowerCase()]
      ?? TASK_POINTS_BY_DIFFICULTY.medium;
  }

  /**
   * Everything this round can be scored on, flattened across its levels.
   *
   * One entry per step, carrying the levels it is set for. A step two levels
   * share appears once, aimed at both — which is what `targetsMember` reads,
   * so a candidate earns it if it is set for their level and it is marked
   * `not_targeted` for them if it is not.
   */
  async workItems(clan) {
    const byStep = new Map();
    for (const rule of this.levelRules(clan)) {
      // eslint-disable-next-line no-await-in-loop
      const found = await this.stepsOfRule(rule);
      for (const i of found.wanted) {
        const step = found.steps[i];
        const existing = byStep.get(step.id);
        if (existing) {
          if (!existing.levels.includes(rule.level)) existing.levels.push(rule.level);
          continue;
        }
        byStep.set(step.id, {
          id: step.id,
          roadmapTaskId: step.id,
          title: step.title,
          kind: step.type,
          points: this.pointsOf(clan, step),
          // Every step a level is set to do counts towards that level's total.
          // A round that wants optional work gives it its own level rule.
          required: true,
          levels: [rule.level],
        });
      }
    }
    return [...byStep.values()];
  }

  /** The levels this round aims work at — what `targetsMember` needs to know. */
  roundLevels(clan) {
    return [...new Set(this.levelRules(clan).map((r) => r.level))];
  }

  /** The round's terms, with the defaults filled in. */
  selectionSettings(clan) {
    const stored = clan?.selectionSettings || {};
    const quota = Number.isInteger(Number(stored.quota)) && Number(stored.quota) > 0 ? Number(stored.quota) : SELECTION_DEFAULTS.quota;
    const waitlistSize = Number.isInteger(Number(stored.waitlistSize)) && Number(stored.waitlistSize) >= 0
      ? Number(stored.waitlistSize) : SELECTION_DEFAULTS.waitlistSize;
    return {
      quota,
      waitlistSize,
      qualificationDueAt: stored.qualificationDueAt || null,
      scoringPolicy: { difficultyPoints: this.difficultyPoints(clan) },
      // Read back as well as written: a settings screen that could not see the
      // chosen clans would blank them the first time anybody pressed Save.
      targetClanIds: Array.isArray(stored.targetClanIds) ? stored.targetClanIds : [],
      /*
       * Who counts as ready to be selected: at least this share of the points
       * their work is worth, and at least this share of their work approved.
       * 0 means "no bar". The Selection screen filters on these and can select
       * everyone who meets them in one go.
       */
      criteria: {
        minScorePct: pct(stored.criteria?.minScorePct),
        minDonePct: pct(stored.criteria?.minDonePct),
      },
    };
  }

  /** Set how many this round takes, and on what curve. */
  async setSelectionSettings(clanId, settings, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round has a quota');

    const next = { ...(clan.selectionSettings || {}) };
    if (settings.quota !== undefined) {
      const quota = Number(settings.quota);
      if (!Number.isInteger(quota) || quota < 1) throw new ValidationError('The quota is a whole number of places, at least one');
      next.quota = quota;
    }
    if (settings.waitlistSize !== undefined) {
      const size = Number(settings.waitlistSize);
      if (!Number.isInteger(size) || size < 0) throw new ValidationError('The waitlist is a whole number of places, or none');
      next.waitlistSize = size;
    }
    if (settings.qualificationDueAt !== undefined) {
      const due = settings.qualificationDueAt ? new Date(settings.qualificationDueAt) : null;
      if (due && Number.isNaN(due.getTime())) throw new ValidationError('That qualification deadline is not a date');
      next.qualificationDueAt = due ? due.toISOString() : null;
    }
    if (settings.targetClanIds !== undefined) {
      const ids = Array.isArray(settings.targetClanIds) ? [...new Set(settings.targetClanIds.filter(Boolean))] : [];
      if (ids.length) {
        // Any programme the actor may place into. A clan already on the list
        // stays, so saving the quota never trips over a colleague's choice.
        await require('./poolPlacementService').assertDestinations(
          { programId: clan.programId }, ids, actor, { keep: clan.selectionSettings?.targetClanIds || [] },
        );
      }
      next.targetClanIds = ids;
    }
    if (settings.criteria !== undefined) {
      const c = settings.criteria || {};
      const check = (value, what) => {
        const n = Number(value ?? 0);
        if (!Number.isInteger(n) || n < 0 || n > 100) throw new ValidationError(`${what} is a whole percentage, 0 to 100`);
        return n;
      };
      next.criteria = {
        minScorePct: check(c.minScorePct, 'The minimum score'),
        minDonePct: check(c.minDonePct, 'The minimum work done'),
      };
    }
    if (settings.scoringPolicy !== undefined) {
      const curve = settings.scoringPolicy?.difficultyPoints || {};
      const clean = {};
      for (const [key, value] of Object.entries(curve)) {
        const points = Number(value);
        if (!Number.isInteger(points) || points < 0 || points > MAX_WORK_POINTS) {
          throw new ValidationError(`"${key}" work must be worth a whole number of points`);
        }
        clean[String(key).toLowerCase()] = points;
      }
      next.scoringPolicy = { difficultyPoints: clean };
    }

    const before = clan.selectionSettings || {};
    await clan.update({ selectionSettings: next });
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_SELECTION_SETTINGS_SET',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: next,
      oldValues: before,
    }).catch(() => {});
    return this.selectionSettings(await clan.reload());
  }

  /**
   * Open this candidate's selection record on the round, or keep the one they
   * have in step with where they are.
   *
   * The record is `PoolMember`: a decision, its reason, the confirmed score,
   * the rank and the placement attempt, none of which belongs on a clan
   * membership. It is opened on joining so the round can list who is in the
   * running before anybody has done any work.
   *
   * Only for mentees. A mentor in a round is reviewing it, not in it.
   */
  /**
   * Who is IN a round, per round: the people whose mentee membership of it is
   * active or paused.
   *
   * A selection record outlives its membership on purpose — remove somebody
   * and add them back and they keep their decision, score and work. So the
   * record alone does not say "in the round"; this does. Without it a removed
   * candidate went on being counted, ranked and handed work on a round whose
   * own clan review (which reads memberships) no longer showed them.
   */
  async liveCandidateIds(clanIds) {
    const ids = [...new Set((Array.isArray(clanIds) ? clanIds : [clanIds]).filter(Boolean))];
    const out = new Map(ids.map((id) => [id, new Set()]));
    if (!ids.length) return out;
    const rows = await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: ids }, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
      attributes: ['clanId', 'userId'],
      raw: true,
    });
    for (const r of rows) out.get(r.clanId)?.add(r.userId);
    return out;
  }

  /**
   * A `PoolMember` where-fragment: still in this round. Somebody already
   * placed stays visible — their placement is the round's record of them even
   * once they have left it for their clan.
   */
  async inRound(clanId) {
    const live = [...((await this.liveCandidateIds(clanId)).get(clanId) || [])];
    return {
      [Op.and]: [{
        [Op.or]: [
          ...(live.length ? [{ userId: { [Op.in]: live } }] : []),
          { placedAt: { [Op.ne]: null } },
        ],
      }],
    };
  }

  async ensureSelectionRecord(clanId, userId, { transaction = null } = {}) {
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'kind'], transaction });
    if (!clan || !isPoolClan(clan)) return null;
    const membership = await models.ClanMembership.findOne({
      where: { clanId, userId, role: 'mentee' },
      attributes: ['id', 'level'],
      transaction,
    });
    if (!membership) return null;
    const user = await models.User.findByPk(userId, { attributes: ['id', 'email', 'firstName', 'lastName'], transaction });
    if (!user) return null;

    const existing = await models.PoolMember.findOne({ where: { clanId, userId }, transaction });
    if (existing) {
      const changed = {};
      if (existing.clanMembershipId !== membership.id) changed.clanMembershipId = membership.id;
      // The membership is where the level lives; the record follows it so the
      // ranking is always read against the level they are actually at.
      if ((existing.level || null) !== (membership.level || null)) changed.level = membership.level || null;
      if (Object.keys(changed).length) await existing.update(changed, { transaction });
      return existing;
    }

    return models.PoolMember.create({
      clanId,
      clanMembershipId: membership.id,
      poolId: null,
      userId,
      email: String(user.email).trim().toLowerCase(),
      level: membership.level || null,
      status: 'active',
      details: { firstName: user.firstName, lastName: user.lastName, source: 'application' },
    }, { transaction });
  }

  /**
   * Tie this candidate's selection record to the application they came in on.
   *
   * The record is opened by joining, which knows nothing about an intake, so
   * the link is made by whatever placed them. It is what lets a later change
   * to the application's level reach the round, and what tells placement which
   * intake a selected candidate applied through.
   */
  async linkApplication(clanId, userId, applicationId) {
    if (!applicationId) return 0;
    const [n] = await models.PoolMember.update(
      { applicationId },
      { where: { clanId, userId, applicationId: null } },
    );
    return n;
  }

  /**
   * Hand this member the work for their level.
   *
   * Called when somebody joins a round and whenever their level changes. Safe
   * to run again: a step they already hold is left as it is, so a replayed
   * join never doubles the work or the email.
   *
   * Returns what happened, so a caller can say why somebody got nothing rather
   * than leaving an operator to guess.
   */
  async assignLevelWork(clanId, userId, { actorId = null } = {}) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan || !isPoolClan(clan)) return { assigned: 0, reason: 'not_a_round' };

    const membership = await models.ClanMembership.findOne({
      where: { clanId, userId, role: 'mentee' },
      attributes: ['id', 'level', 'status'],
    });
    if (!membership) return { assigned: 0, reason: 'not_a_member' };
    if (membership.status !== 'active') return { assigned: 0, reason: 'not_active' };

    // No level, or no rule for it: nothing is assigned and nothing is sent.
    if (!membership.level) return { assigned: 0, reason: 'no_level' };
    const rules = this.rulesFor(clan, membership.level);
    if (!rules.length) return { assigned: 0, reason: 'no_rule_for_level', level: membership.level };

    let assigned = 0;
    let reason = 'already_assigned';
    for (const rule of rules) {
      // eslint-disable-next-line no-await-in-loop
      const out = await this._assignRule(clan, rule, userId, actorId);
      assigned += out.assigned;
      if (!out.assigned && reason === 'already_assigned' && out.reason !== 'already_assigned') reason = out.reason;
    }
    if (!assigned) return { assigned: 0, reason, level: membership.level };
    return { assigned, level: membership.level, roadmapId: rules[0].roadmapId };
  }

  /** Hand one rule's steps to one member, skipping any they already hold. */
  async _assignRule(clan, rule, userId, actorId) {
    const clanId = clan.id;
    const linearRoadmapService = require('./linearRoadmapService');
    const { steps, wanted } = await this.stepsOfRule(rule);
    if (!steps.length) return { assigned: 0, reason: 'roadmap_has_no_steps' };
    if (!wanted.length) return { assigned: 0, reason: 'no_steps_chosen' };

    // Already holding some of it: a replayed join must not hand it out twice.
    const held = await models.AssignedTask.scope('withPoolWork').findAll({
      where: {
        menteeId: userId,
        clanId,
        roadmapTaskId: wanted.map((i) => steps[i].id),
        status: OPEN_OR_DONE,
      },
      attributes: ['roadmapTaskId'],
    });
    const alreadyHeld = new Set(held.map((t) => t.roadmapTaskId));
    const todo = wanted.filter((i) => !alreadyHeld.has(steps[i].id));
    if (!todo.length) return { assigned: 0, reason: 'already_assigned' };

    /*
     * No `dueDate`, deliberately: each step then takes its own
     * `dueOffsetDays`, counted from now — which is the moment this member
     * joined. One shared deadline would give a late arrival less time than an
     * early one for the same piece of work.
     */
    await linearRoadmapService.assignToMentee(
      actorId || clan.leadMentorId || clan.createdBy,
      rule.roadmapId,
      userId,
      todo[0],
      null,
      null,
      todo,
      null,
      clanId,
    );
    // A course step is an Edorax seat too: take it now.
    await this._enrollCourses(clan, userId, todo.map((i) => steps[i].id));

    return { assigned: todo.length };
  }

  /**
   * One candidate's work in this round, and anything they are waiting on.
   *
   * What the per-candidate drawer opens with. Their work is clan work, so it
   * is read the way a clan reads it; the requests for more time are ordinary
   * submission rows flagged as such, which is where the deadline machinery
   * keeps them.
   */
  async candidateWork(clanId, userId) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { clanId, menteeId: userId, status: { [Op.ne]: 'cancelled' } },
      attributes: ['id', 'status', 'dueDate', 'createdAt', 'titleOverride', 'roadmapTaskId'],
      include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['id', 'title', 'type', 'difficulty'], required: false }],
      order: [['dueDate', 'ASC'], ['createdAt', 'ASC']],
    });

    const submissions = tasks.length ? await models.TaskSubmission.findAll({
      where: { assignedTaskId: { [Op.in]: tasks.map((t) => t.id) }, extensionRequested: true },
      order: [['version', 'DESC']],
    }) : [];

    return {
      work: tasks.map((t) => ({
        id: t.id,
        title: t.titleOverride || t.roadmapTask?.title || 'Work',
        kind: t.roadmapTask?.type || 'task',
        difficulty: t.roadmapTask?.difficulty || null,
        points: t.roadmapTask ? this.pointsOf(clan, t.roadmapTask) : null,
        status: t.status,
        dueDate: t.dueDate,
      })),
      extensions: submissions.map((sub) => ({
        id: sub.id,
        taskId: sub.assignedTaskId,
        days: sub.extensionDays,
        reason: sub.extensionReason,
        status: sub.extensionStatus,
        askedAt: sub.submittedAt,
      })),
    };
  }

  /**
   * Give one candidate a roadmap's work, on top of whatever their level
   * already gave them.
   *
   * The level rules say what a level does; this is the exception an operator
   * makes for one person. Each step keeps its own `dueOffsetDays` counted from
   * now, exactly as a level's work does, and a step they already hold is left
   * alone so pressing the button twice costs nothing.
   */
  async giveWork(clanId, userId, { roadmapId, stepIndexes = null }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round gives work this way');

    const membership = await models.ClanMembership.findOne({
      where: { clanId, userId, role: 'mentee' }, attributes: ['id', 'status'],
    });
    if (!membership) throw new NotFoundError('That person is not a candidate in this round');

    const linearRoadmapService = require('./linearRoadmapService');
    const steps = await linearRoadmapService.getSteps(roadmapId);
    if (!steps.length) throw new ValidationError('That work has no steps');

    const wanted = Array.isArray(stepIndexes) && stepIndexes.length
      ? stepIndexes.filter((i) => Number.isInteger(i) && i >= 0 && i < steps.length)
      : steps.map((_, i) => i);
    if (!wanted.length) throw new ValidationError('Choose at least one step');

    const held = await models.AssignedTask.scope('withPoolWork').findAll({
      where: {
        menteeId: userId, clanId,
        roadmapTaskId: wanted.map((i) => steps[i].id),
        status: OPEN_OR_DONE,
      },
      attributes: ['roadmapTaskId'],
    });
    const already = new Set(held.map((t) => t.roadmapTaskId));
    const todo = wanted.filter((i) => !already.has(steps[i].id));
    if (!todo.length) return { assigned: 0, reason: 'already_assigned' };

    await linearRoadmapService.assignToMentee(
      actor?.id || clan.leadMentorId || clan.createdBy,
      roadmapId, userId, todo[0], null, null, todo, null, clanId,
    );
    const courses = await this._enrollCourses(clan, userId, todo.map((i) => steps[i].id));
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_GIVEN',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { userId, roadmapId, steps: todo.length },
    }).catch(() => {});
    return { assigned: todo.length, courseFailures: courses.failed };
  }

  /**
   * Take one piece of work back from a candidate.
   *
   * Scoped to the round on purpose: the task id alone would let a round cancel
   * work belonging to a clan, or to another round, which is the kind of reach
   * a selection screen should not have.
   */
  async takeWorkBack(clanId, taskId, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const task = await models.AssignedTask.scope('withPoolWork').findOne({ where: { id: taskId, clanId } });
    if (!task) throw new NotFoundError('That work is not part of this round');

    const taskService = require('./taskService');
    await taskService.unassignTask(task.id, actor?.id || clan.leadMentorId || clan.createdBy, 'mentor');
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_TAKEN_BACK',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { taskId, menteeId: task.menteeId },
    }).catch(() => {});
    return { taken: 1 };
  }

  /**
   * Grant or refuse one request for more time, from the round's own screen.
   *
   * The request is checked against THIS round first, so a round can only
   * answer its own; the decision itself goes through the ordinary deadline
   * machinery, which is what moves the date and records the answer.
   */
  async answerExtension(clanId, submissionId, { approved, newDueDate = null }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const submission = await models.TaskSubmission.findByPk(submissionId, { attributes: ['id', 'assignedTaskId'] });
    if (!submission) throw new NotFoundError('That request is not part of this round');
    const task = await models.AssignedTask.scope('withPoolWork').findOne({
      where: { id: submission.assignedTaskId, clanId }, attributes: ['id'],
    });
    if (!task) throw new NotFoundError('That request is not part of this round');

    return require('./submissionService').handleExtensionRequest(
      submissionId, actor?.id || clan.leadMentorId || clan.createdBy, Boolean(approved), newDueDate,
    );
  }

  /**
   * Who reviews this round.
   *
   * The round IS a clan, so this is the clan's mentor roster — read here so
   * the round's own screen can show and manage it, rather than sending an
   * admin somewhere else to find out whether their round has anybody on it.
   */
  async mentors(clanId) {
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'kind'] });
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const rows = await models.ClanMembership.findAll({
      where: { clanId, role: { [Op.in]: MENTOR_CLAN_ROLES }, status: { [Op.in]: ['active', 'paused'] } },
      include: [{
        model: models.User, as: 'user',
        attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl'],
        required: true,
      }],
      order: [['joinedAt', 'ASC']],
    });
    return rows.map((m) => ({
      id: m.user.id,
      name: `${m.user.firstName || ''} ${m.user.lastName || ''}`.trim() || m.user.email,
      email: m.user.email,
      avatarUrl: m.user.profilePictureUrl || null,
      role: m.role,
      status: m.status,
    }));
  }

  /**
   * Give the whole round more time, in one go.
   *
   * Each candidate's deadline is their own — work is due N days after THEY
   * joined — which is the fair shape but makes "everybody gets another week"
   * a trip through every candidate in the round. This moves each open
   * deadline by the same number of days, so the relative windows people were
   * given are preserved rather than flattened onto one shared date.
   *
   * Only unfinished work moves. A deadline on something already handed in and
   * approved is history, and rewriting history is how a round stops being a
   * record of what happened.
   */
  async extendEveryone(clanId, { days, level = null } = {}, actor = null) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > MAX_EXTENSION_DAYS) {
      throw new ValidationError(`Give a number of days between 1 and ${MAX_EXTENSION_DAYS}`);
    }

    // Whose work moves. A level narrows it to the people at that level, which
    // is what you want when one level's work went out late.
    let menteeIds = null;
    if (level) {
      const members = await models.PoolMember.findAll({
        where: { clanId, level }, attributes: ['userId'], raw: true,
      });
      menteeIds = members.map((m) => m.userId).filter(Boolean);
      if (!menteeIds.length) return { moved: 0, days: n, level };
    }

    /*
     * One UPDATE that adds the interval to each row's own date, rather than
     * loading rows and saving them back. Each candidate keeps the window they
     * were given — and a row loaded without `organizationId` and saved reads
     * as a change of workspace ownership to the scoping hook, which is a trap
     * this avoids entirely. `n` is an integer already checked to be 1..180,
     * so the literal carries no caller text.
     */
    const [moved] = await models.AssignedTask.scope('withPoolWork').update(
      { dueDate: sequelize.literal(`due_date + (INTERVAL '1 day' * ${n})`) },
      {
        where: {
          clanId,
          status: { [Op.notIn]: ['cancelled', 'completed'] },
          dueDate: { [Op.ne]: null },
          ...(menteeIds ? { menteeId: { [Op.in]: menteeIds } } : {}),
        },
      },
    );
    if (!moved) return { moved: 0, days: n, level };

    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_ROUND_DEADLINES_EXTENDED',
      entityType: 'Clan',
      entityId: clanId,
      newValues: { days: n, level: level || null, moved },
    }).catch(() => {});

    return { moved, days: n, level };
  }

  /**
   * The roadmap this round owns for one level, made on demand.
   *
   * A round's work has to live on a roadmap, because everything the round
   * does — handing work out the moment somebody joins, each step's own "due
   * N days after it reaches them", scoring by difficulty — already runs on
   * roadmap steps. Making the admin go and author one first, in another part
   * of the product, before their round can do anything, is the part that was
   * wrong. So the round owns one per level and fills it itself.
   *
   * An existing rule's roadmap is reused, including one chosen from the
   * programme's own roadmaps: adding a piece of work to a level that already
   * points somewhere adds it THERE rather than quietly starting again.
   */
  /**
   * The round's OWN roadmap for a level — where work typed for that level
   * lives. Never a programme roadmap a level merely picked steps from: adding
   * to that would change somebody else's roadmap under them.
   *
   * Rules written before `own` existed are recognised by the name and
   * description this method has always given the roadmaps it makes.
   */
  async _ownRuleRoadmap(clan, level) {
    for (const rule of this.rulesFor(clan, level)) {
      // eslint-disable-next-line no-await-in-loop
      const roadmap = await models.Roadmap.findByPk(rule.roadmapId, { attributes: ['id', 'name', 'description'] });
      if (!roadmap) continue;
      if (rule.own || this._looksOwn(clan, level, roadmap)) return roadmap;
    }
    return null;
  }

  _looksOwn(clan, level, roadmap) {
    return roadmap?.description === `The work this round sets for ${level}.`
      && String(roadmap?.name || '').startsWith(`${clan.name} — `);
  }

  async _roadmapForLevel(clan, level, actor) {
    const existing = await this._ownRuleRoadmap(clan, level);
    if (existing) return existing;
    return models.Roadmap.create({
      programId: clan.programId,
      name: `${clan.name} — ${level}`,
      description: `The work this round sets for ${level}.`,
      source: 'org',
      published: true,
      skillTags: [],
      ownerMentorId: actor?.id || clan.leadMentorId || clan.createdBy || null,
    });
  }

  /**
   * Add one piece of work to a level, and give it to everybody at that level.
   *
   * This is what the round was missing. Work by level could only point at a
   * whole roadmap somebody had already authored elsewhere, so a round with no
   * roadmap in its programme had an empty list and no way out of it — and the
   * pool this replaced let you simply type a piece of work and say who it was
   * for.
   *
   * Everyone already at the level gets it now; anybody who joins at that
   * level later gets it on the way in, through the rule this sets. Their days
   * are counted from when the work reaches THEM, so a late arrival gets the
   * same window as the first.
   */
  async addWork(clanId, {
    level, title, description = null, type = 'assignment', difficulty = 'medium', dueOffsetDays = null, deliverable = null,
    acceptanceCriteria = null, openSourceOrgIds = null, talkIds = null, estimatedHours = null, courseId = null,
  }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round sets work by level');

    const forLevel = String(level || '').trim();
    if (!forLevel) throw new ValidationError('Say which level this work is for');
    /*
     * A course is an Edorax course: checked to exist for this workspace now,
     * and every candidate at the level is enrolled on it as they are given it.
     */
    let course = null;
    if (type === 'course') {
      if (!courseId) throw new ValidationError('Choose the course');
      course = (await require('./courseService').prepare(courseId, { checkSeats: false })).course;
    }
    const name = String(title || '').trim() || course?.title || '';
    if (!name) throw new ValidationError('Give the work a title');
    if (!TASK_POINTS_BY_DIFFICULTY[difficulty]) {
      throw new ValidationError(`Choose a difficulty: ${Object.keys(TASK_POINTS_BY_DIFFICULTY).join(', ')}`);
    }
    const days = dueOffsetDays == null || dueOffsetDays === '' ? null : Number(dueOffsetDays);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new ValidationError('Give a number of days between 1 and 365');
    }
    /*
     * A level's work lives on a roadmap step, and a step cannot carry a quiz
     * kit, an interview kit, a course seat or a discussion group — those are
     * set up per assignment. Refused here, rather than saved as a step that
     * would reach candidates with nothing behind it.
     */
    if (!LEVEL_WORK_TYPES.includes(type)) {
      throw new ValidationError(`A level's work can be: ${LEVEL_WORK_TYPES.join(', ')}`);
    }
    const criteria = Array.isArray(acceptanceCriteria)
      ? acceptanceCriteria.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 30)
      : null;
    const hours = estimatedHours == null || estimatedHours === '' ? null : Number(estimatedHours);

    const roadmap = await this._roadmapForLevel(clan, forLevel, actor);
    const last = await models.RoadmapTask.findOne({
      where: { roadmapId: roadmap.id }, order: [['taskOrder', 'DESC']], attributes: ['taskOrder'],
    });
    const step = await models.RoadmapTask.create({
      roadmapId: roadmap.id,
      title: name.slice(0, 200),
      description: description ? String(description) : (course?.description || name),
      // Both are NOT NULL on the model. A piece of work typed in a hurry
      // still has to say what handing it in looks like, so it falls back to
      // the plain thing rather than refusing the save.
      deliverable: deliverable ? String(deliverable) : (course ? 'Finish the course on Edorax' : 'Hand in your work here.'),
      type,
      difficulty,
      taskOrder: (last?.taskOrder ?? 0) + 1,
      dueOffsetDays: days,
      ...(criteria && criteria.length ? { acceptanceCriteria: criteria } : {}),
      ...(Array.isArray(openSourceOrgIds) && openSourceOrgIds.length ? { openSourceOrgIds } : {}),
      ...(Array.isArray(talkIds) && talkIds.length ? { talkIds } : {}),
      ...(Number.isFinite(hours) && hours > 0 ? { estimatedHours: hours } : {}),
    });

    // The level now has this work, which is also what makes a later joiner
    // get it. Its other work — steps picked from other roadmaps — stays.
    const ownBefore = this.levelRules(clan).find((r) => r.level === forLevel && r.roadmapId === roadmap.id);
    const rules = this.levelRules(clan).filter((r) => !(r.level === forLevel && r.roadmapId === roadmap.id));
    const courses = { ...(ownBefore?.courses || {}), ...(course ? { [step.id]: course.courseId } : {}) };
    rules.push({
      level: forLevel, roadmapId: roadmap.id, stepIndexes: null, own: true,
      ...(Object.keys(courses).length ? { courses } : {}),
    });
    await this.setLevelRules(clan.id, rules, actor);
    // `giveWork` below reads the course map off the clan, so it must see the new one.
    await clan.reload();

    // And everybody already standing at that level. Idempotent per person:
    // `giveWork` skips a step they already hold.
    const members = await models.PoolMember.findAll({
      where: { clanId, level: forLevel, ...(await this.inRound(clanId)) }, attributes: ['userId'], raw: true,
    });
    let given = 0;
    for (const member of members) {
      if (!member.userId) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.giveWork(clanId, member.userId, { roadmapId: roadmap.id, stepIndexes: [step.taskOrder - 1] }, actor);
        given += 1;
      } catch (error) {
        logger.warn('[round] could not give new work to a candidate', { clanId, userId: member.userId, message: error.message });
      }
    }

    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_ADDED',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { level: forLevel, title: name, difficulty, dueOffsetDays: days, given },
    }).catch(() => {});

    return { step: step.toJSON(), roadmapId: roadmap.id, given };
  }

  /**
   * Set a level to do some steps of an existing roadmap, and give them to
   * everybody already at that level.
   *
   * The roadmap is pointed at, not copied: the level's rule names it and the
   * chosen steps, so what a candidate holds and what they are scored on are
   * the same steps. Adding more steps from a roadmap the level already uses
   * widens that rule rather than adding a second one.
   */
  async addLevelSteps(clanId, { level, roadmapId, stepIndexes = null }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round sets work by level');
    const forLevel = String(level || '').trim();
    if (!forLevel) throw new ValidationError('Say which level this work is for');
    if (!roadmapId) throw new ValidationError('Choose a roadmap');

    const linearRoadmapService = require('./linearRoadmapService');
    const steps = await linearRoadmapService.getSteps(roadmapId);
    if (!steps.length) throw new ValidationError('That roadmap has no steps');
    const picked = Array.isArray(stepIndexes) && stepIndexes.length
      ? [...new Set(stepIndexes.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < steps.length))]
      : steps.map((_, i) => i);
    if (!picked.length) throw new ValidationError('Choose at least one step');

    const rules = this.levelRules(clan);
    const existing = rules.find((r) => r.level === forLevel && r.roadmapId === roadmapId);
    if (existing) {
      // Already the whole roadmap: nothing to widen.
      let widened = existing.stepIndexes ? [...new Set([...existing.stepIndexes, ...picked])].sort((a, b) => a - b) : null;
      if (widened && widened.length === steps.length) widened = null;
      existing.stepIndexes = widened;
    } else {
      rules.push({
        level: forLevel,
        roadmapId,
        stepIndexes: picked.length === steps.length ? null : [...picked].sort((a, b) => a - b),
      });
    }
    await this.setLevelRules(clan.id, rules, actor);

    const members = await models.PoolMember.findAll({
      where: { clanId, level: forLevel, decision: { [Op.or]: [null, { [Op.notIn]: models.PoolMember.EXITED }] }, ...(await this.inRound(clanId)) },
      attributes: ['userId'],
      raw: true,
    });
    let given = 0;
    for (const member of members) {
      if (!member.userId) continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        const out = await this.giveWork(clanId, member.userId, { roadmapId, stepIndexes: picked }, actor);
        if (out.assigned) given += 1;
      } catch (error) {
        logger.warn('[round] could not give level steps to a candidate', { clanId, userId: member.userId, message: error.message });
      }
    }

    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_LEVEL_STEPS_ADDED',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { level: forLevel, roadmapId, stepIndexes: picked, given },
    }).catch(() => {});

    return { roadmapId, stepIndexes: picked, given };
  }

  /**
   * Give work to a lot of candidates at once.
   *
   * One at a time is the whole job when a round has twenty people in it:
   * open a person, choose the work, close, open the next. This takes either
   * an existing roadmap (optionally just some of its steps) or a piece of
   * work typed on the spot, and a set of candidates — everybody, one level,
   * or a hand-picked few.
   *
   * Idempotent per person: somebody who already holds the work is skipped
   * and counted, because the honest answer to "they already have it" is to
   * say so rather than hand them a second copy.
   *
   * Deliberately NOT the same thing as `addWork`. That sets what a LEVEL
   * does, so it keeps applying to whoever joins later. This is a one-off
   * handout to the people standing here now.
   */
  async assignWork(clanId, { who = null, level = null, userIds = null, roadmapId = null, stepIndexes = null, custom = null }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round gives work this way');
    if (!roadmapId && !custom?.title) throw new ValidationError('Choose a roadmap, or write the work you want to give');

    // Who. A withdrawn or disqualified candidate is out of the running, so
    // handing them work would be busywork for somebody who has left.
    const where = { clanId, decision: { [Op.or]: [null, { [Op.notIn]: models.PoolMember.EXITED }] }, ...(await this.inRound(clanId)) };
    if (Array.isArray(userIds) && userIds.length) where.userId = { [Op.in]: userIds };
    else if (who === 'level' || level) where.level = level;
    const members = await models.PoolMember.findAll({ where, attributes: ['userId'], raw: true });
    const targets = [...new Set(members.map((m) => m.userId).filter(Boolean))];

    /*
     * A piece typed on the spot still has to live on a roadmap, because that
     * is what the round's machinery assigns from. It goes on the round's own
     * roadmap for "given by hand", kept apart from the level roadmaps so a
     * one-off handout never silently becomes what a level does.
     */
    let useRoadmapId = roadmapId;
    let useSteps = stepIndexes;
    if (!useRoadmapId) {
      const [roadmap] = await models.Roadmap.findOrCreate({
        where: { programId: clan.programId, name: `${clan.name} — given by hand` },
        defaults: {
          programId: clan.programId,
          name: `${clan.name} — given by hand`,
          description: 'Work this round handed out directly, rather than by level.',
          source: 'org',
          published: true,
          skillTags: [],
          ownerMentorId: actor?.id || clan.leadMentorId || clan.createdBy || null,
        },
      });
      const last = await models.RoadmapTask.findOne({
        where: { roadmapId: roadmap.id }, order: [['taskOrder', 'DESC']], attributes: ['taskOrder'],
      });
      const difficulty = custom.difficulty || 'medium';
      if (!TASK_POINTS_BY_DIFFICULTY[difficulty]) throw new ValidationError('Choose a difficulty');
      const days = custom.dueOffsetDays == null || custom.dueOffsetDays === '' ? null : Number(custom.dueOffsetDays);
      if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
        throw new ValidationError('Give a number of days between 1 and 365');
      }
      const order = (last?.taskOrder ?? 0) + 1;
      await models.RoadmapTask.create({
        roadmapId: roadmap.id,
        title: String(custom.title).trim().slice(0, 200),
        description: custom.description ? String(custom.description) : String(custom.title).trim(),
        deliverable: custom.deliverable ? String(custom.deliverable) : 'Hand in your work here.',
        type: custom.type || 'assignment',
        difficulty,
        taskOrder: order,
        dueOffsetDays: days,
      });
      useRoadmapId = roadmap.id;
      useSteps = [order - 1];
    }

    let assigned = 0;
    let alreadyHad = 0;
    const failed = [];
    for (const userId of targets) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const out = await this.giveWork(clanId, userId, { roadmapId: useRoadmapId, stepIndexes: useSteps }, actor);
        if (out.assigned) assigned += 1; else alreadyHad += 1;
      } catch (error) {
        failed.push({ userId, reason: error.message });
      }
    }

    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_ASSIGNED_IN_BULK',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { roadmapId: useRoadmapId, who: who || (userIds ? 'picked' : 'everyone'), level, assigned, alreadyHad, failed: failed.length },
    }).catch(() => {});

    return { assigned, alreadyHad, failed, targets: targets.length };
  }

  /**
   * Take one piece of the round's work away.
   *
   * It stops being given to anybody new and is cancelled for everybody still
   * carrying it — but NOT for somebody who has already handed it in. Erasing
   * what they did to tidy up the round would be the wrong way round, and the
   * score is built from what was reviewed.
   */
  async removeWork(clanId, roadmapTaskId, actor, { level = null } = {}) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const step = await models.RoadmapTask.findByPk(roadmapTaskId, { attributes: ['id', 'roadmapId'] });
    if (!step) throw new NotFoundError('That work does not exist');
    const rules = this.levelRules(clan);
    const touching = rules.filter((r) => r.roadmapId === step.roadmapId && (!level || r.level === level));
    if (!touching.length) {
      throw new NotFoundError('That work is not part of this round');
    }

    /*
     * A step on a roadmap the round only picked from belongs to somebody
     * else's roadmap: it is dropped from this level's rule, never deleted.
     * Only work typed for the round, on its own roadmap, is deleted.
     */
    const roadmap = await models.Roadmap.findByPk(step.roadmapId, { attributes: ['id', 'name', 'description'] });
    const owned = touching.every((r) => r.own || this._looksOwn(clan, r.level, roadmap));
    if (!owned) {
      const linearRoadmapService = require('./linearRoadmapService');
      const steps = await linearRoadmapService.getSteps(step.roadmapId);
      const index = steps.findIndex((x) => x.id === step.id);
      const next = [];
      for (const r of rules) {
        if (!touching.includes(r)) { next.push(r); continue; }
        const current = r.stepIndexes || steps.map((_, i) => i);
        const left = current.filter((i) => i !== index);
        if (left.length) next.push({ ...r, stepIndexes: left });
      }
      await this.setLevelRules(clan.id, next, actor);
    }

    // Only the people at the level(s) it was taken from lose it.
    const levels = [...new Set(touching.map((r) => r.level))];
    const atLevels = await models.PoolMember.findAll({
      where: { clanId, level: { [Op.in]: levels } }, attributes: ['userId'], raw: true,
    });
    const userIds = atLevels.map((m) => m.userId).filter(Boolean);
    const open = !userIds.length ? [] : await models.AssignedTask.scope('withPoolWork').findAll({
      where: {
        clanId,
        roadmapTaskId,
        menteeId: { [Op.in]: userIds },
        status: { [Op.in]: ['assigned', 'not_started', 'in_progress', 'revision_needed'] },
      },
      attributes: ['id'],
    });
    for (const task of open) {
      // eslint-disable-next-line no-await-in-loop
      await this.takeWorkBack(clanId, task.id, actor).catch((error) => {
        logger.warn('[round] could not take work back', { taskId: task.id, message: error.message });
      });
    }

    if (owned) {
      await models.RoadmapTask.destroy({ where: { id: roadmapTaskId } });

      // A level whose roadmap is now empty has no work, and must say so rather
      // than point at an empty list.
      const left = await models.RoadmapTask.count({ where: { roadmapId: step.roadmapId } });
      if (!left) {
        await this.setLevelRules(clan.id, rules.filter((r) => r.roadmapId !== step.roadmapId), actor);
      }
    }

    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_REMOVED',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { roadmapTaskId, cancelled: open.length },
    }).catch(() => {});

    return { removed: true, cancelled: open.length };
  }

  /** Every request for more time in this round that nobody has answered. */
  async openExtensions(clanId) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const tasks = await models.AssignedTask.scope('withPoolWork').findAll({
      where: { clanId, status: { [Op.ne]: 'cancelled' } },
      attributes: ['id', 'menteeId', 'dueDate', 'titleOverride', 'roadmapTaskId'],
      include: [
        { model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'], required: false },
        { model: models.User, as: 'mentee', attributes: ['id', 'firstName', 'lastName', 'email'], required: false },
      ],
    });
    if (!tasks.length) return [];

    const waiting = await models.TaskSubmission.findAll({
      where: {
        assignedTaskId: { [Op.in]: tasks.map((t) => t.id) },
        extensionRequested: true,
        extensionStatus: 'pending',
      },
      order: [['version', 'DESC']],
    });
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    return waiting.map((sub) => {
      const task = taskById.get(sub.assignedTaskId);
      return {
        id: sub.id,
        taskId: sub.assignedTaskId,
        taskTitle: task?.titleOverride || task?.roadmapTask?.title || 'Work',
        dueDate: task?.dueDate || null,
        days: sub.extensionDays,
        reason: sub.extensionReason,
        status: sub.extensionStatus,
        askedAt: sub.submittedAt,
        candidate: task?.mentee
          ? {
            id: task.mentee.id,
            name: `${task.mentee.firstName || ''} ${task.mentee.lastName || ''}`.trim(),
            email: task.mentee.email,
          }
          : { id: task?.menteeId || null, name: '', email: '' },
      };
    });
  }

  /**
   * The level a member is at, changed — and their work swapped to match.
   *
   * Work they already hold for the old level is left alone: it is what they
   * have been doing, and taking it back would throw away finished work and
   * release any provider seat behind it. The new level's work is added.
   */
  async setMemberLevel(clanId, userId, level, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round places members by level');

    const membership = await models.ClanMembership.findOne({ where: { clanId, userId, role: 'mentee' } });
    if (!membership) throw new NotFoundError('That person is not a candidate in this round');

    const next = level ? String(level).trim().slice(0, 40) : null;
    const before = membership.level || null;
    if (before === next) return { membership, assigned: 0, unchanged: true };

    await membership.update({ level: next });
    // The selection record is ranked on the level they are at, so it follows.
    await models.PoolMember.update({ level: next }, { where: { clanId, userId } });
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_MEMBER_LEVEL_SET',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { userId, level: next },
      oldValues: { level: before },
    }).catch(() => {});

    const out = await this.assignLevelWork(clanId, userId, { actorId: actor?.id || null });
    return { membership, ...out };
  }

  /**
   * Fired after somebody is placed into a round. Never allowed to fail the
   * placement itself — a membership that exists with no work yet is a problem
   * an operator can see and fix; a placement that rolled back is not.
   */
  async afterJoin(clanId, userId, { actorId = null } = {}) {
    try {
      // The record first: a candidate with no work yet is still in the running
      // and must be visible to the round, where one with no record is invisible.
      await this.ensureSelectionRecord(clanId, userId);
      return await this.assignLevelWork(clanId, userId, { actorId });
    } catch (error) {
      logger.warn('[pool-clan] level work not assigned on join', { clanId, userId, message: error.message });
      return { assigned: 0, reason: 'failed', error: error.message };
    }
  }
}

module.exports = new PoolClanService();
