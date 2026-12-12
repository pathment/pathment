'use strict';

/**
 * Move clans — the handover pool's "move these clans' mentees into that clan".
 *
 * The same move scripts/merge-clans-into-clan.js makes (clanMergeService):
 * each mentee joins the target the way a standing clan is joined, their work,
 * submissions, attachments, roadmap progress and daily log come with them, and
 * the unfinished originals in a live source clan are retired so nobody's work
 * is in two queues. This puts a screen and a permission on it.
 *
 * Who: `clan.merge`, which a super admin holds and anybody can be given at a
 * programme through the "Clan mover" role (Roles & Access). Every clan named —
 * sources and target — must be in a programme where the caller holds it.
 *
 * How: a move can take minutes (one transaction per mentee, so the database is
 * never locked for long), which is longer than a web request may last. `start`
 * records a ClanMove row, answers at once, and runs the move in the
 * background inside the workspace's context; the screen polls `get`. If the
 * process restarts mid-move the row is reported as interrupted, and running
 * the same move again finishes it — every step skips what is already done.
 */

const { Op } = require('sequelize');
const { models } = require('../db');
const authz = require('./authzService');
const clanMerge = require('./clanMergeService');
const clanService = require('./clanService');
const { board } = require('./clanBoard');
const { suggest, normGender } = require('./clanSuggest');
const { PERMISSIONS: P } = require('../config/permissions');
const { isPoolClan, isStandingClan } = require('../config/clanKinds');
const { getRequestContext, runWithRequestContext, createAuditLog } = require('../utils/auditContext');
const logger = require('../utils/logger');
const { ForbiddenError, NotFoundError, ValidationError, ConflictError } = require('../utils/errors/errorTypes');

/** A running move whose row has not moved for this long is treated as interrupted. */
const STALE_MS = 10 * 60 * 1000;
const PLACED = ['active', 'paused'];

const fullName = (u) => (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'Someone' : 'Someone');

class ClanMoveService {
  /** Programme ids the caller may move clans in; null = every programme. */
  async _scope(user) {
    const scope = await authz.programsWhereCan(user, P.CLAN_MERGE);
    if (Array.isArray(scope) && !scope.length) {
      throw new ForbiddenError('You do not have permission to move clans');
    }
    return scope;
  }

  _assertInScope(scope, programId, what = 'That clan') {
    if (scope === null) return;
    if (!programId || !scope.includes(programId)) {
      throw new ForbiddenError(`${what} is in a programme where you cannot move clans`);
    }
  }

  /**
   * The programmes and clans the caller can move between, as clan cards (the
   * same facts every placement screen shows). `canReceive` says whether people
   * may be moved INTO a clan, and `receiveProblem` why not.
   */
  async options(user, { programId = null } = {}) {
    const scope = await this._scope(user);
    const programWhere = scope === null ? {} : { id: { [Op.in]: scope } };
    const programs = await models.Program.findAll({
      where: programWhere, attributes: ['id', 'name', 'status', 'closedAt'], order: [['name', 'ASC']],
    });
    const programIds = programs.map((p) => p.id);
    const chosen = programId && programIds.includes(programId) ? programId : null;

    const clans = await models.Clan.findAll({
      where: {
        programId: { [Op.in]: chosen ? [chosen] : programIds },
        status: { [Op.ne]: 'archived' },
        kind: { [Op.ne]: 'pool' },
      },
      include: [
        { model: models.User, as: 'leadMentor', attributes: ['id', 'firstName', 'lastName', 'gender'], required: false },
        { model: models.Program, as: 'program', attributes: ['id', 'name', 'status', 'closedAt'], required: false },
      ],
      order: [['name', 'ASC']],
    });
    const cards = await board(clans, { problemOf: (c, card) => (card.hasLead ? null : 'No lead mentor') });
    const byId = new Map(clans.map((c) => [c.id, c]));

    // Who could lead a new clan: the mentors already working in these clans.
    const mentorSeats = clans.length ? await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: clans.map((c) => c.id) }, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: 'active' },
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl'] }],
    }) : [];
    const mentors = new Map();
    for (const s of mentorSeats) {
      if (!s.user || mentors.has(s.userId)) continue;
      mentors.set(s.userId, {
        id: s.userId, firstName: s.user.firstName, lastName: s.user.lastName,
        email: s.user.email, profilePictureUrl: s.user.profilePictureUrl || null,
      });
    }

    return {
      unrestricted: scope === null,
      canCreateClan: await this._canCreateIn(user, chosen),
      // The screen prefills the email's reason with this; the admin may rewrite it.
      defaultMessage: require('./clanGroupChat').DEFAULT_MOVE_REASON,
      mentors: [...mentors.values()].sort((a, b) => fullName(a).localeCompare(fullName(b))),
      programs: programs.map((p) => ({ id: p.id, name: p.name, closed: Boolean(p.closedAt) })),
      clans: cards.map((card) => {
        const problem = clanMerge.targetProblem(byId.get(card.id));
        return { ...card, canReceive: !problem, receiveProblem: problem };
      }),
    };
  }

  async _canCreateIn(user, programId) {
    if (!programId) return false;
    return authz.canInProgram(user, P.CLAN_CREATE, programId);
  }

  /**
   * What moving these clans would do, before anything is done: who moves
   * (with their photo, gender and how much work they have), which mentors
   * would join the target, and the target clans ranked by the shared rules —
   * the first one suggested.
   */
  async preview(user, { fromClanIds = [], toClanId = null } = {}) {
    const scope = await this._scope(user);
    const ids = [...new Set((fromClanIds || []).filter(Boolean))];
    if (!ids.length) throw new ValidationError('Pick at least one clan to move');

    const sources = await models.Clan.findAll({ where: { id: { [Op.in]: ids } } });
    if (sources.length !== ids.length) throw new NotFoundError('A clan was not found');
    for (const c of sources) {
      this._assertInScope(scope, c.programId, c.name);
      if (isPoolClan(c)) throw new ValidationError(`${c.name} is a selection round — place its candidates instead`);
    }
    const programIds = [...new Set(sources.map((c) => c.programId))];
    if (programIds.length > 1) {
      throw new ValidationError('Pick clans from one programme — work only carries within a programme');
    }
    const programId = programIds[0];

    const seats = await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: ids }, role: 'mentee', status: { [Op.in]: PLACED } },
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'gender', 'profilePictureUrl', 'status'] }],
    });
    const byUser = new Map();
    for (const s of seats) {
      const row = byUser.get(s.userId) || {
        id: s.userId, name: fullName(s.user), email: s.user?.email || null,
        avatarUrl: s.user?.profilePictureUrl || null, gender: normGender(s.user?.gender),
        suspended: s.user?.status === 'suspended', clanIds: [], paused: true,
      };
      row.clanIds.push(s.clanId);
      if (s.status === 'active') row.paused = false;
      byUser.set(s.userId, row);
    }
    const mentees = [...byUser.values()];

    // How much work each would carry: everything they did in this programme's clans.
    const work = mentees.length ? await models.AssignedTask.findAll({
      where: { menteeId: { [Op.in]: mentees.map((m) => m.id) }, clanId: { [Op.in]: ids } },
      attributes: ['menteeId', 'status'],
      raw: true,
    }) : [];
    const counts = new Map();
    for (const t of work) {
      const c = counts.get(t.menteeId) || { done: 0, open: 0 };
      if (t.status === 'completed') c.done += 1;
      else if (t.status !== 'cancelled') c.open += 1;
      counts.set(t.menteeId, c);
    }
    for (const m of mentees) Object.assign(m, counts.get(m.id) || { done: 0, open: 0 });
    mentees.sort((a, b) => a.name.localeCompare(b.name));

    // Mentors who set this work and would join the target as co-mentors.
    const mentorSeats = await models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: ids }, role: { [Op.in]: ['lead_mentor', 'co_mentor'] }, status: 'active' },
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }],
    });
    const mentors = [];
    for (const s of mentorSeats) {
      if (mentors.some((m) => m.id === s.userId)) continue;
      mentors.push({ id: s.userId, name: fullName(s.user), avatarUrl: s.user?.profilePictureUrl || null, role: s.role });
    }

    // Who the group is: a clan for one gender only suggests itself when the
    // group clearly is that gender (the same 80% the board uses for a clan).
    const known = mentees.filter((m) => m.gender);
    const female = known.filter((m) => m.gender === 'female').length;
    const groupGender = known.length >= 3 && female / known.length >= 0.8 ? 'female'
      : known.length >= 3 && (known.length - female) / known.length >= 0.8 ? 'male' : null;

    const { clans } = await this.options(user, { programId });
    const candidates = clans.filter((c) => !ids.includes(c.id));
    // Every clan is asked to fit the whole group: the other n-1 are "planned".
    const planned = new Map(candidates.map((c) => [c.id, Math.max(0, mentees.length - 1)]));
    const receivable = candidates.filter((c) => c.canReceive);
    const pick = suggest(
      { gender: groupGender, excludeClanIds: ids },
      receivable,
      { rules: { matchLevel: false }, planned },
    );

    return {
      programId,
      sources: sources.map((c) => ({ id: c.id, name: c.name, kind: c.kind, frozen: Boolean(c.frozenAt) })),
      mentees,
      mentors,
      group: {
        size: mentees.length,
        gender: groupGender,
        female,
        male: known.length - female,
        unknown: mentees.length - known.length,
        openTasks: mentees.reduce((n, m) => n + m.open, 0),
        doneTasks: mentees.reduce((n, m) => n + m.done, 0),
      },
      suggestedClanId: pick.clanId,
      suggestedReason: pick.clanId ? pick.reason : pick.reason || null,
      targets: candidates,
      // What a chosen target would do, so the screen can say it before the click.
      target: toClanId ? candidates.find((c) => c.id === toClanId) || null : null,
    };
  }

  /**
   * Start a move. Either `toClanId`, or `newClan: { name, leadMentorId }` to
   * create a standing clan in the sources' programme and move into it.
   */
  async start(user, { fromClanIds = [], toClanId = null, newClan = null, menteeIds = null, withMentors = true, message = null } = {}) {
    // What the moved mentees are told, in the admin's words; blank = the standard reason.
    const note = typeof message === 'string' && message.trim() ? message.trim().slice(0, 1000) : null;
    const scope = await this._scope(user);
    const ids = [...new Set((fromClanIds || []).filter(Boolean))];
    if (!ids.length) throw new ValidationError('Pick at least one clan to move');
    const sources = await models.Clan.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name', 'programId'] });
    if (sources.length !== ids.length) throw new NotFoundError('A clan was not found');
    for (const c of sources) this._assertInScope(scope, c.programId, c.name);
    const programId = sources[0].programId;

    let targetId = toClanId;
    if (!targetId && newClan) {
      const name = String(newClan.name || '').trim();
      if (!name) throw new ValidationError('Name the new clan');
      if (!(await authz.canInProgram(user, P.CLAN_CREATE, programId))) {
        throw new ForbiddenError('You cannot create clans in this programme');
      }
      /*
       * `standingApproval` is the flag for "the authority to make a standing
       * clan was established upstream" — here, by `clan.merge` + `clan.create`
       * at this programme, checked just above. The plan gate still applies.
       */
      const created = await clanService.createClan({
        programId,
        name,
        kind: 'standing',
        leadMentorId: newClan.leadMentorId || null,
        tags: Array.isArray(newClan.tags) ? newClan.tags : [],
      }, user.id, { standingApproval: true });
      targetId = created.id;
    }
    if (!targetId) throw new ValidationError('Pick the clan to move them into');

    const target = await models.Clan.findByPk(targetId, { attributes: ['id', 'name', 'programId'] });
    if (!target) throw new NotFoundError('Target clan not found');
    this._assertInScope(scope, target.programId, target.name);
    if (ids.includes(target.id)) throw new ValidationError('A clan cannot be moved into itself');

    // One move into a clan at a time: two at once would race on the same rows.
    const busy = await models.ClanMove.findOne({ where: { toClanId: target.id, status: 'running' } });
    if (busy && !this._isStale(busy)) {
      throw new ConflictError(`A move into ${target.name} is already running`);
    }
    if (busy) await busy.update({ status: 'failed', error: 'Interrupted — the server restarted during the move', finishedAt: new Date() });

    // Fail now, with the reason, rather than in the background.
    const p = await clanMerge.plan({ fromClanIds: ids, toClanId: target.id, menteeIds });
    if (!p.mentees.length) throw new ValidationError('Nobody to move — these clans have no mentees left');

    const move = await models.ClanMove.create({
      programId,
      fromClanIds: ids,
      toClanId: target.id,
      menteeIds: Array.isArray(menteeIds) && menteeIds.length ? menteeIds : null,
      withMentors: withMentors !== false,
      status: 'running',
      progress: { done: 0, total: p.mentees.length, failed: 0 },
      startedBy: user.id,
    });

    // Detached on purpose: the request answers now and the screen polls.
    const ctx = { ...getRequestContext(), workspaceJob: true };
    setImmediate(() => {
      runWithRequestContext(ctx, () => this._run(move.id, user, note)).catch((error) => {
        logger.error('[clanMove] background run failed', { moveId: move.id, message: error.message });
      });
    });

    return this.get(user, move.id);
  }

  async _run(moveId, user, message = null) {
    const move = await models.ClanMove.findByPk(moveId);
    if (!move) return;
    try {
      const report = await clanMerge.merge({
        fromClanIds: move.fromClanIds,
        toClanId: move.toClanId,
        menteeIds: move.menteeIds,
        withMentors: move.withMentors,
        actorId: user.id,
        onProgress: (progress) => move.update({ progress }),
        message,
      });
      report.message = message;
      await move.update({
        status: report.failed.length && !report.mentees.length ? 'failed' : 'done',
        report,
        progress: { done: report.mentees.length + report.failed.length, total: report.mentees.length + report.failed.length, failed: report.failed.length },
        error: report.failed.length ? `${report.failed.length} could not be moved` : null,
        finishedAt: new Date(),
      });
    } catch (error) {
      await move.update({ status: 'failed', error: error.message, finishedAt: new Date() }).catch(() => {});
      throw error;
    }
    await createAuditLog({
      userId: user.id, action: 'CLAN_MOVE_FINISHED', entityType: 'ClanMove', entityId: move.id,
      newValues: { toClanId: move.toClanId, fromClanIds: move.fromClanIds, status: move.status },
    }).catch(() => {});
  }

  _isStale(move) {
    return move.status === 'running' && Date.now() - new Date(move.updatedAt).getTime() > STALE_MS;
  }

  _shape(move, clanNames) {
    const report = move.report || null;
    const sum = (k) => (report?.mentees || []).reduce((n, m) => n + (m[k] || 0), 0);
    const interrupted = this._isStale(move);
    return {
      id: move.id,
      status: interrupted ? 'interrupted' : move.status,
      progress: move.progress || {},
      error: interrupted ? 'Interrupted before it finished — run it again to finish it' : move.error,
      fromClans: move.fromClanIds.map((id) => ({ id, name: clanNames.get(id) || 'A removed clan' })),
      toClan: move.toClanId ? { id: move.toClanId, name: clanNames.get(move.toClanId) || 'A removed clan' } : null,
      menteeIds: move.menteeIds,
      withMentors: move.withMentors,
      startedBy: move.starter ? { id: move.starter.id, name: fullName(move.starter) } : null,
      createdAt: move.createdAt,
      finishedAt: move.finishedAt,
      totals: report ? {
        moved: report.mentees.length,
        failed: report.failed.length,
        tasks: sum('tasks'),
        submissions: sum('submissions'),
        feedback: sum('feedback'),
        files: sum('files'),
        roadmaps: sum('roadmaps'),
        logs: sum('logs'),
        retired: sum('cancelled'),
        leftBehind: sum('leftBehind'),
        mentorsAdded: (report.mentorsAdded || []).map((m) => m.name),
      } : null,
      failures: report ? report.failed.map((f) => ({ name: f.name, error: f.error })) : [],
    };
  }

  async _names(moves) {
    const ids = [...new Set(moves.flatMap((m) => [...m.fromClanIds, m.toClanId]).filter(Boolean))];
    if (!ids.length) return new Map();
    const clans = await models.Clan.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name'] });
    return new Map(clans.map((c) => [c.id, c.name]));
  }

  async get(user, id) {
    const scope = await this._scope(user);
    const move = await models.ClanMove.findByPk(id, {
      include: [{ model: models.User, as: 'starter', attributes: ['id', 'firstName', 'lastName'] }],
    });
    if (!move) throw new NotFoundError('Move not found');
    this._assertInScope(scope, move.programId, 'That move');
    return this._shape(move, await this._names([move]));
  }

  async list(user, { limit = 10 } = {}) {
    const scope = await this._scope(user);
    const moves = await models.ClanMove.findAll({
      where: scope === null ? {} : { programId: { [Op.in]: scope } },
      include: [{ model: models.User, as: 'starter', attributes: ['id', 'firstName', 'lastName'] }],
      order: [['createdAt', 'DESC']],
      limit: Math.min(Number(limit) || 10, 50),
    });
    const names = await this._names(moves);
    return moves.map((m) => this._shape(m, names));
  }
}

module.exports = new ClanMoveService();
module.exports.ClanMoveService = ClanMoveService;
