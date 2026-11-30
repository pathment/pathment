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
    return { attached: { id: cohort.id, name: cohort.name } };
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
      }));
  }

  /** The rule for one level, or null when the round has nothing for it. */
  ruleFor(clan, level) {
    if (!level) return null;
    return this.levelRules(clan).find((r) => r.level === level) || null;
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
      if (seen.has(level)) throw new ValidationError(`There are two rules for ${level}`);
      seen.add(level);
      if (!raw.roadmapId) throw new ValidationError(`Choose the work for ${level}`);
      const roadmap = await models.Roadmap.findByPk(raw.roadmapId, { attributes: ['id'] });
      if (!roadmap) throw new ValidationError(`The work chosen for ${level} no longer exists`);
      clean.push({
        level: level.slice(0, 40),
        roadmapId: roadmap.id,
        stepIndexes: Array.isArray(raw.stepIndexes) && raw.stepIndexes.length ? raw.stepIndexes : null,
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
    const rule = this.ruleFor(clan, level);
    if (!rule) return null;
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
      const found = await this.stepsFor(clan, rule.level);
      if (!found) continue;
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
        const found = await models.Clan.findAll({ where: { id: ids }, attributes: ['id', 'programId'] });
        if (found.length !== ids.length || found.some((c) => c.programId !== clan.programId)) {
          throw new ValidationError('Every clan this round places into must belong to its programme');
        }
      }
      next.targetClanIds = ids;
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
    const rule = this.ruleFor(clan, membership.level);
    if (!rule) return { assigned: 0, reason: 'no_rule_for_level', level: membership.level };

    const linearRoadmapService = require('./linearRoadmapService');
    const { steps, wanted } = await this.stepsFor(clan, membership.level);
    if (!steps.length) return { assigned: 0, reason: 'roadmap_has_no_steps', level: membership.level };
    if (!wanted.length) return { assigned: 0, reason: 'no_steps_chosen', level: membership.level };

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
    if (!todo.length) return { assigned: 0, reason: 'already_assigned', level: membership.level };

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

    return { assigned: todo.length, level: membership.level, roadmapId: rule.roadmapId };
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
    await createAuditLog({
      userId: actor?.id || null,
      action: 'POOL_CLAN_WORK_GIVEN',
      entityType: 'Clan',
      entityId: clan.id,
      newValues: { userId, roadmapId, steps: todo.length },
    }).catch(() => {});
    return { assigned: todo.length };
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
  async _roadmapForLevel(clan, level, actor) {
    const rule = this.ruleFor(clan, level);
    if (rule?.roadmapId) {
      const existing = await models.Roadmap.findByPk(rule.roadmapId, { attributes: ['id'] });
      if (existing) return existing;
    }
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
  async addWork(clanId, { level, title, description = null, type = 'assignment', difficulty = 'medium', dueOffsetDays = null, deliverable = null }, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('Only a selection round sets work by level');

    const forLevel = String(level || '').trim();
    if (!forLevel) throw new ValidationError('Say which level this work is for');
    const name = String(title || '').trim();
    if (!name) throw new ValidationError('Give the work a title');
    if (!TASK_POINTS_BY_DIFFICULTY[difficulty]) {
      throw new ValidationError(`Choose a difficulty: ${Object.keys(TASK_POINTS_BY_DIFFICULTY).join(', ')}`);
    }
    const days = dueOffsetDays == null || dueOffsetDays === '' ? null : Number(dueOffsetDays);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new ValidationError('Give a number of days between 1 and 365');
    }

    const roadmap = await this._roadmapForLevel(clan, forLevel, actor);
    const last = await models.RoadmapTask.findOne({
      where: { roadmapId: roadmap.id }, order: [['taskOrder', 'DESC']], attributes: ['taskOrder'],
    });
    const step = await models.RoadmapTask.create({
      roadmapId: roadmap.id,
      title: name.slice(0, 200),
      description: description ? String(description) : name,
      // Both are NOT NULL on the model. A piece of work typed in a hurry
      // still has to say what handing it in looks like, so it falls back to
      // the plain thing rather than refusing the save.
      deliverable: deliverable ? String(deliverable) : 'Hand in your work here.',
      type,
      difficulty,
      taskOrder: (last?.taskOrder ?? 0) + 1,
      dueOffsetDays: days,
    });

    // The level now has work, which is also what makes a later joiner get it.
    const rules = this.levelRules(clan).filter((r) => r.level !== forLevel);
    rules.push({ level: forLevel, roadmapId: roadmap.id, stepIndexes: null });
    await this.setLevelRules(clan.id, rules, actor);

    // And everybody already standing at that level. Idempotent per person:
    // `giveWork` skips a step they already hold.
    const members = await models.PoolMember.findAll({
      where: { clanId, level: forLevel }, attributes: ['userId'], raw: true,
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
    const where = { clanId, decision: { [Op.or]: [null, { [Op.notIn]: models.PoolMember.EXITED }] } };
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
  async removeWork(clanId, roadmapTaskId, actor) {
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');

    const step = await models.RoadmapTask.findByPk(roadmapTaskId, { attributes: ['id', 'roadmapId'] });
    if (!step) throw new NotFoundError('That work does not exist');
    const rules = this.levelRules(clan);
    if (!rules.some((r) => r.roadmapId === step.roadmapId)) {
      throw new NotFoundError('That work is not part of this round');
    }

    const open = await models.AssignedTask.scope('withPoolWork').findAll({
      where: {
        clanId,
        roadmapTaskId,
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

    await models.RoadmapTask.destroy({ where: { id: roadmapTaskId } });

    // A level whose roadmap is now empty has no work, and must say so rather
    // than point at an empty list.
    const left = await models.RoadmapTask.count({ where: { roadmapId: step.roadmapId } });
    if (!left) {
      await this.setLevelRules(clan.id, rules.filter((r) => r.roadmapId !== step.roadmapId), actor);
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
