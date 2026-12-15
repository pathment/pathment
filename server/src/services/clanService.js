const { models, sequelize } = require('../db');
const { NotFoundError, ValidationError, ConflictError, AuthorizationError, ForbiddenError } = require('../utils/errors/errorTypes');
const { createAuditLog } = require('../utils/auditContext');
const { ROLES } = require('../config/roles');
const authzService = require('./authzService');
const { PERMISSIONS: P } = require('../config/permissions');
const { VISIBLE_MEMBERSHIP_STATUSES, strongestClanRole } = require('../config/membership');
const { ensureMenteeProfile } = require('./menteeProfile');
const standingClanService = require('./standingClanService');
const clanLifecycleService = require('./clanLifecycleService');
const { mirrorPriorWork } = require('./standingWorkMirror');
const clanGroupChat = require('./clanGroupChat');
const avatarService = require('./clanAvatarService');
const gamificationService = require('./gamificationService');
const { CLAN_KINDS, isProgrammeClan, isNonProgrammeClan, isPoolClan, isStandingClan } = require('../config/clanKinds');

// The permissions a co-mentor holds by default — and therefore the exact set a
// lead mentor / admin may toggle on or off for an individual co-mentor. Derived
// from the co_mentor role bundle so it can never drift from the source of truth.
const CO_MENTOR_PERMISSIONS = ROLES.co_mentor.permissions;

/**
 * Clan service - clans are mentor-led groups inside a Program. A mentee is
 * placed into a clan (clan-based assignment, replacing 1:1 matching) and
 * inherits the clan's mentor(s). Membership roles are clan-scoped.
 */

// Which platform capability a clan role implies.
const CAPABILITY_FOR_CLAN_ROLE = {
  lead_mentor: 'mentor',
  co_mentor: 'mentor',
  core_team: 'mentor',
  mentee: 'mentee'
};

// The mentor-side roles. A person holds AT MOST ONE of these per clan (they
// swap in place), and independently may also be a 'mentee' of the same clan.
const MENTOR_CLAN_ROLES = ['lead_mentor', 'co_mentor', 'core_team'];

// Most → least authority, for collapsing a dual-role member to the single role
// a UI needs to name ("what am I here?").
// Shared with anything else that has to answer "what is this person in this
// clan?" — see config/membership.
const strongestRole = strongestClanRole;

class ClanService {
  /**
   * Ensure a user holds a platform capability (adds it if missing). Used when
   * an admin/lead assigns a clan role, so the user can switch into that view.
   */
  async ensureCapability(user, capability, transaction, { clan = null } = {}) {
    // Roles are derived from workspace grants. Never edit the account-wide
    // capability array when somebody joins a clan in just one workspace.
    if (capability === 'mentor') {
      await models.MentorProfile.findOrCreate({ where: { userId: user.id }, transaction });
    } else if (capability === 'mentee') {
      /*
       * A selection round's members are candidates, not mentees, so they get
       * no mentee profile until they are placed out of it. The profile is what
       * `authzService.isPoolCandidateOnly` reads, and creating one opens the
       * whole learner portal — community, announcements, the directory — to
       * somebody who has only applied. Mentors running the round are
       * unaffected: a pool clan still needs its mentor profiles.
       */
      if (isPoolClan(clan)) return user;
      await ensureMenteeProfile(user.id, { transaction });
    }
    return user;
  }

  /**
   * Reconcile roster-based badges only after the membership is committed.
   *
   * This deliberately uses the existing idempotent gamification service
   * instead of a process-local EventEmitter queue. An in-memory queue loses
   * work on restart and cannot coordinate across Heroku dynos. Roster checks
   * are small enough to run directly; true bulk recalculation belongs in a
   * durable database-backed job.
   */
  reconcileClanMemberBadges({ organizationId, clanId, userId, role }, transaction = null) {
    if (!organizationId || !clanId || !userId || !role) {
      console.warn('[clanService] skipped badge reconciliation: missing organizationId/clanId/userId/role');
      return;
    }
    const payload = { organizationId, clanId, userId, role };
    const reconcile = async () => {
      try {
        await gamificationService.reconcileClanMembershipBadges(payload);
      } catch (error) {
        // A badge is derived recognition. Never turn a successfully committed
        // roster change into an apparent failure because reconciliation failed.
        console.error('[Gamification] clan roster badge reconciliation failed:', {
          clanId,
          userId,
          role,
          error: error?.message,
        });
      }
    };
    if (transaction && typeof transaction.afterCommit === 'function') {
      transaction.afterCommit(reconcile);
    } else {
      return reconcile();
    }
  }

  async listClans({ programId, programIds, status, userId, search, page, limit, kind, mentees, mentors, sort } = {}) {
    const { Op } = require('sequelize');
    const where = {};
    const kinds = String(kind || '').split(',').map((k) => k.trim()).filter((k) => CLAN_KINDS.includes(k));
    if (kinds.length) where.kind = { [Op.in]: kinds };
    if (Array.isArray(programIds)) {
      const allowed = programId ? programIds.filter((id) => id === programId) : programIds;
      where.programId = { [Op.in]: allowed };
    } else if (programId) {
      where.programId = programId;
    }
    if (status) where.status = status;

    // Full-text-ish search across name, tags, program name and lead-mentor name.
    const term = (search || '').trim();
    if (term) {
      const like = `%${term}%`;
      where[Op.or] = [
        { name: { [Op.iLike]: like } },
        sequelize.where(sequelize.fn('array_to_string', sequelize.col('Clan.tags'), ' '), { [Op.iLike]: like }),
        sequelize.where(sequelize.col('program.name'), { [Op.iLike]: like }),
        sequelize.where(
          sequelize.fn('concat', sequelize.col('leadMentor.first_name'), ' ', sequelize.col('leadMentor.last_name')),
          { [Op.iLike]: like }
        )
      ];
    }

    const baseInclude = [
      {
        model: models.Program,
        as: 'program',
        attributes: ['id', 'name', 'pictureUrl', 'status', 'startDate', 'endDate', 'closedAt']
      },
      { model: models.User, as: 'leadMentor', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] }
    ];

    /**
     * Active member counts, as SQL, so the directory can filter and sort on
     * them across every page rather than only the one in view.
     *
     * Correlated on "Clan".id: the outer query is the workspace-scoped Clan
     * read, and a clan's memberships belong to its workspace, so these
     * subqueries cannot reach another tenant's rows.
     */
    const menteeCountSql = sequelize.literal(
      `(SELECT COUNT(*) FROM clan_memberships cm WHERE cm.clan_id = "Clan"."id" AND cm.status = 'active' AND cm.role = 'mentee')`
    );
    const mentorCountSql = sequelize.literal(
      `(SELECT COUNT(*) FROM clan_memberships cm WHERE cm.clan_id = "Clan"."id" AND cm.status = 'active' AND cm.role IN ('lead_mentor', 'co_mentor', 'core_team'))`
    );
    const countFilters = [];
    const RANGES = {
      mentees: { none: [0, 0], few: [1, 9], many: [10, null] },
      mentors: { none: [0, 0], one: [1, 1], several: [2, null] },
    };
    for (const [key, sql, value] of [['mentees', menteeCountSql, mentees], ['mentors', mentorCountSql, mentors]]) {
      const range = RANGES[key][value];
      if (!range) continue;
      const [min, max] = range;
      countFilters.push(sequelize.where(sql, { [Op.gte]: min }));
      if (max != null) countFilters.push(sequelize.where(sql, { [Op.lte]: max }));
    }
    if (countFilters.length) where[Op.and] = [...(where[Op.and] || []), ...countFilters];

    // Default: cohorts first, then standing clans, then selection rounds;
    // newest first within each.
    const kindRank = sequelize.literal(`CASE "Clan"."kind" WHEN 'cohort' THEN 0 WHEN 'standing' THEN 1 WHEN 'pool' THEN 2 ELSE 3 END`);
    const ORDERS = {
      type: [[kindRank, 'ASC'], ['createdAt', 'DESC']],
      newest: [['createdAt', 'DESC']],
      oldest: [['createdAt', 'ASC']],
      name: [['name', 'ASC']],
      mentees_desc: [[menteeCountSql, 'DESC'], ['name', 'ASC']],
      mentees_asc: [[menteeCountSql, 'ASC'], ['name', 'ASC']],
      mentors_desc: [[mentorCountSql, 'DESC'], ['name', 'ASC']],
      mentors_asc: [[mentorCountSql, 'ASC'], ['name', 'ASC']],
    };
    const order = [...(ORDERS[sort] || ORDERS.type), ['id', 'ASC']];

    // ── Paginated mode (admin list): capped page + grouped member counts ──────
    if (limit != null) {
      const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
      const parsedPage = Math.max(1, Number(page) || 1);
      const { rows, count } = await models.Clan.findAndCountAll({
        where,
        include: baseInclude, // belongsTo only → safe with limit, no row multiplication
        order,
        limit: parsedLimit,
        offset: (parsedPage - 1) * parsedLimit,
        distinct: true,
        subQuery: false // so the search can reference joined program/leadMentor columns
      });

      // One grouped query for this page's member counts (avoids hasMany + limit).
      const ids = rows.map((c) => c.id);
      const countsByClan = {};
      if (ids.length) {
        const grouped = await models.ClanMembership.findAll({
          where: { clanId: { [Op.in]: ids }, status: 'active' },
          attributes: ['clanId', 'role', [sequelize.fn('COUNT', sequelize.col('id')), 'n']],
          group: ['clanId', 'role'],
          raw: true
        });
        for (const g of grouped) {
          const c = (countsByClan[g.clanId] ||= { menteeCount: 0, mentorCount: 0 });
          if (g.role === 'mentee') c.menteeCount += Number(g.n);
          else if (String(g.role).includes('mentor') || g.role === 'core_team') c.mentorCount += Number(g.n);
        }
      }
      const clans = rows.map((c) => {
        const json = c.toJSON();
        json.menteeCount = countsByClan[c.id]?.menteeCount || 0;
        json.mentorCount = countsByClan[c.id]?.mentorCount || 0;
        return json;
      });
      return { clans, total: count, page: parsedPage, limit: parsedLimit };
    }

    // ── Unpaginated mode (dropdowns/pickers): lean + a hard runaway guard ─────
    const clans = await models.Clan.findAll({
      where,
      include: baseInclude,
      order: [['createdAt', 'DESC']],
      subQuery: false,
      limit: 1000
    });
    return clans;
  }

  /**
   * One clan with its roster. `viewer` is who is asking: someone who can change
   * the clan's members also gets each member's gender ('female' | 'male' |
   * null), which the admin drawer filters by. Nobody else does — this route is
   * open to any signed-in user, and gender is not theirs to read.
   */
  async getClanById(clanId, viewer = null) {
    const { Op } = require('sequelize');
    const clan = await models.Clan.findByPk(clanId, {
      include: [
        { model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status'] },
        { model: models.User, as: 'leadMentor', attributes: ['id', 'firstName', 'lastName', 'profilePictureUrl'] },
        {
          model: models.ClanMembership,
          as: 'memberships',
          required: false,
          // Include paused mentees too (they stay in the clan) so the admin can
          // see and resume them here. The `status` field tells them apart.
          where: { status: { [Op.in]: ['active', 'paused'] } },
          include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl', 'role', 'status'] }]
        }
      ]
    });

    if (!clan) throw new NotFoundError('Clan not found');

    // Co-mentors / core-team can also be granted via the scoped-RBAC RoleAssignment
    // table (Admin → Roles & Access) WITHOUT a clan_memberships row. The permission
    // layer reads both, but the roster here historically only read clan_memberships,
    // so an IAM-granted co-mentor was invisible on the Clan Team page even though
    // their access worked. Merge those grants in so the displayed team matches the
    // people who actually mentor the clan. (Membership rows win on conflict.)
    // Keyed by user AND role: someone can legitimately appear twice (a mentee of
    // this clan who also co-mentors it), so a per-user key would swallow one of
    // the two — which is exactly the roster row a dual-role member was missing.
    const out = clan.toJSON();
    const memberships = out.memberships || [];
    const key = (userId, role) => `${userId}:${role}`;
    const seenRoles = new Set(memberships.map((m) => key(m.userId, m.role)));

    const grants = await models.RoleAssignment.findAll({
      where: { scopeType: 'clan', scopeId: clanId, role: { [Op.in]: MENTOR_CLAN_ROLES } },
      attributes: ['id', 'userId', 'role'],
    });
    const missing = grants.filter((g) => g.userId && !seenRoles.has(key(g.userId, g.role)));
    if (missing.length) {
      const users = await models.User.findAll({
        where: { id: { [Op.in]: [...new Set(missing.map((g) => g.userId))] } },
        attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl', 'role'],
      });
      const userById = new Map(users.map((u) => [u.id, u.toJSON()]));
      for (const g of missing) {
        if (seenRoles.has(key(g.userId, g.role))) continue; // de-dupe across multiple grants
        const u = userById.get(g.userId);
        if (!u) continue;
        seenRoles.add(key(g.userId, g.role));
        memberships.push({
          id: `ra-${g.id}`,        // synthetic — there's no clan_memberships row
          clanId,
          userId: g.userId,
          role: g.role,
          status: 'active',
          source: 'role_assignment', // lets the UI/remove path know it's IAM-granted
          user: u,
        });
      }
    }
    out.memberships = memberships;
    if (viewer && memberships.length
      && await authzService.can(viewer, P.CLAN_MANAGE_MEMBERS, await authzService.scopeOfClan(clanId))) {
      const { normGender } = require('./clanSuggest');
      const people = await models.User.findAll({
        where: { id: { [Op.in]: [...new Set(memberships.map((m) => m.userId).filter(Boolean))] } },
        attributes: ['id', 'gender'],
      });
      const genderOf = new Map(people.map((u) => [u.id, normGender(u.gender)]));
      for (const m of memberships) m.gender = genderOf.get(m.userId) ?? null;
    }
    return out;
  }

  /**
   * `standingApproval` means "this came from an approved mentor request".
   * `actor` lets an ADMIN make one directly.
   *
   * A standing clan used to be creatable only by approving a request, which
   * is right for a mentor — they ask, an admin decides — and wrong for the
   * admin, who was the decider and still could not make one themselves. The
   * rule being enforced is about AUTHORITY, not about which code path you
   * arrived by, so it now asks that question.
   */
  async createClan(data, createdBy, { transaction: outerTransaction, standingApproval = false, actor = null } = {}) {
    const { programId, name } = data;
    if (!programId || !name) {
      throw new ValidationError('programId and name are required');
    }

    const program = await models.Program.findByPk(programId, { transaction: outerTransaction });
    if (!program) throw new NotFoundError('Program not found');
    const wantsStanding = data.kind === 'standing';
    // A selection round. Like a standing clan it enrols nobody, so it skips
    // the cohort checks; unlike one it needs no plan entitlement, because it
    // is a stage of admission rather than a space that outlives a programme.
    const wantsPool = data.kind === 'pool';
    const adminCreating = wantsStanding && !standingApproval && actor
      ? await require('./authzService').hasAdminAccess(actor)
      : false;
    if (wantsStanding && !standingApproval && !adminCreating) {
      throw new ValidationError('Standing clans are created by approving a mentor request');
    }
    if (wantsStanding) {
      // The plan gate applies however the clan is made — an admin bypassing
      // the request flow must not also bypass the entitlement.
      await require('./standingClanService').assertStandingClanPlan(program.organizationId);
    }
    if (!wantsStanding && !wantsPool && program.status === 'completed') throw new ValidationError('Reopen the program before creating a cohort clan');

    const create = async (transaction) => {
      await require('./organizationService').assertLimit(program.organizationId, 'clans', null, { transaction });
      const clan = await models.Clan.create({
        organizationId: program.organizationId,
        programId,
        kind: wantsPool ? 'pool' : wantsStanding ? 'standing' : 'cohort',
        name,
        description: data.description || null,
        whatsappGroupLink: data.whatsappGroupLink || null,
        leadMentorId: data.leadMentorId || null,
        tags: Array.isArray(data.tags) ? data.tags : [],
        levels: Array.isArray(data.levels) ? data.levels : [],
        countries: Array.isArray(data.countries) ? data.countries : [],
        /**
         * 25 is a COHORT's size — a programme intake is deliberately bounded.
         * A standing clan is an open-ended mentoring space its mentor runs, and
         * giving it the cohort default meant a 34-person cohort could not be
         * carried into its own continuation: it filled at 25 and said "increase
         * its capacity", from a screen with no way to do that. Uncapped unless
         * somebody asks for a cap.
         */
        maxMentees: data.maxMentees ?? (wantsStanding || wantsPool ? null : 25),
        status: data.status || 'active',
        createdBy
      }, { transaction });

      // If a lead mentor was provided, also create their lead_mentor membership
      // and ensure they hold the mentor capability.
      if (data.leadMentorId) {
        const leadUser = await models.User.findByPk(data.leadMentorId, { transaction });
        if (!leadUser) throw new NotFoundError('Lead mentor user not found');
        await this.ensureCapability(leadUser, 'mentor', transaction);
        await models.ClanMembership.create({
          clanId: clan.id,
          userId: data.leadMentorId,
          role: 'lead_mentor',
          status: 'active'
        }, { transaction });
        this.reconcileClanMemberBadges({
          organizationId: clan.organizationId,
          clanId: clan.id,
          userId: data.leadMentorId,
          role: 'lead_mentor',
        }, transaction);
      }

      return clan;
    };
    return outerTransaction ? create(outerTransaction) : sequelize.transaction(create);
  }

  async updateClan(clanId, updates) {
    const { Op } = require('sequelize');
    return sequelize.transaction(async (transaction) => {
      await clanLifecycleService.assertClanWritable(clanId, { transaction });
      const clan = await models.Clan.findByPk(clanId, { transaction });
      if (!clan) throw new NotFoundError('Clan not found');

      const prevLeadId = clan.leadMentorId;
      const allowed = ['name', 'description', 'whatsappGroupLink', 'tags', 'levels', 'countries', 'maxMentees', 'status', 'healthStatus'];
      allowed.forEach((key) => {
        if (updates[key] !== undefined) clan[key] = updates[key];
      });

      // Lead change is more than an FK: the new lead must be a real lead_mentor
      // member (with the mentor capability), and the old lead steps down — so
      // mentored-clan queries and the team view stay correct.
      if (updates.leadMentorId !== undefined && (updates.leadMentorId || null) !== (prevLeadId || null)) {
        const newLeadId = updates.leadMentorId || null;
        clan.leadMentorId = newLeadId;
        if (newLeadId) {
          const leadUser = await models.User.findByPk(newLeadId, { transaction });
          if (!leadUser) throw new NotFoundError('Lead mentor user not found');
          await this.ensureCapability(leadUser, 'mentor', transaction);
          // Reuse a mentor-role row if they already help here; never repurpose a
          // mentee row. Otherwise create their lead_mentor membership.
          const existing = await models.ClanMembership.findOne({
            where: { clanId, userId: newLeadId, role: { [Op.in]: MENTOR_CLAN_ROLES } }, transaction,
          });
          if (existing) { existing.role = 'lead_mentor'; existing.status = 'active'; await existing.save({ transaction }); }
          else { await models.ClanMembership.create({ clanId, userId: newLeadId, role: 'lead_mentor', status: 'active' }, { transaction }); }
          this.reconcileClanMemberBadges({
            organizationId: clan.organizationId,
            clanId,
            userId: newLeadId,
            role: 'lead_mentor',
          }, transaction);
        }
        // Previous lead steps down (a clan has one lead).
        if (prevLeadId && prevLeadId !== newLeadId) {
          await models.ClanMembership.update(
            { status: 'removed' },
            { where: { clanId, userId: prevLeadId, role: 'lead_mentor' }, transaction }
          );
        }
      }

      await clan.save({ transaction });
      return clan;
    });
  }

  /**
   * Add (or reactivate) a member in a clan with a clan-scoped role. This is the
   * clan-based assignment entry point: assigning a mentee here is how they're
   * "matched". Ensures the user gains the implied platform capability.
   *
   * Roles are GRANTED, not swapped wholesale: adding someone as a co-mentor
   * leaves an existing mentee membership intact (a mentee promoted to co-mentor
   * of their own clan stays a mentee there — still on the roster, still gets
   * tasks). Only the mentor roles are mutually exclusive with each other, so
   * lead_mentor / co_mentor / core_team reuse the one mentor row.
   */
  async addMember(clanId, { userId, role, enrollmentId, level = null }, actor = null, { transaction: outerTransaction } = {}) {
    const { Op } = require('sequelize');
    if (!userId || !role) throw new ValidationError('userId and role are required');
    if (!CAPABILITY_FOR_CLAN_ROLE[role]) throw new ValidationError(`Invalid clan role: ${role}`);

    if (actor) {
      const resource = await authzService.scopeOfClan(clanId);
      const canManageTeam = await authzService.can(actor, P.CLAN_MANAGE_MEMBERS, resource);
      const canAddMentee = role === 'mentee' && await authzService.can(actor, P.MENTEE_ADD, resource);
      if (!canManageTeam && !canAddMentee) {
        throw new AuthorizationError('You do not have permission to perform this action');
      }
    }

    const clan = await models.Clan.findByPk(clanId, { transaction: outerTransaction });
    if (!clan) throw new NotFoundError('Clan not found');
    if (clan.frozenAt && isProgrammeClan(clan)) throw new ForbiddenError('This cohort clan is historical. Reopen its program to change the roster.');
    // Nothing outside the programme carries a programme enrollment.
    if (isNonProgrammeClan(clan)) enrollmentId = null;
    if (isStandingClan(clan) && role === 'mentee' && actor && !outerTransaction) {
      return (await standingClanService.addMenteesToStandingClan(clanId, [userId], actor))[0];
    }

    const user = await models.User.findByPk(userId, { transaction: outerTransaction });
    if (!user) throw new NotFoundError('User not found');

    // One mentee placement per clan. The same person may be a mentee of several
    // clans at once; adding clan B must not touch clan A. Duplicate same-clan
    // mentee membership is still refused. Reassign/transfer remains replacement.
    if (role === 'mentee') {
      const placed = await models.ClanMembership.findOne({
        where: { userId, clanId, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
        include: [{ model: models.Clan, as: 'clan', attributes: ['id', 'name'] }],
        transaction: outerTransaction,
      });
      if (placed) {
        const who = `${user.firstName} ${user.lastName}`.trim() || user.email;
        throw new ConflictError(`${who} is already a mentee of this clan.`);
      }
    }

    const place = async (transaction) => {
      await this.ensureCapability(user, CAPABILITY_FOR_CLAN_ROLE[role], transaction, { clan });

      // The row this grant occupies: the person's mentor row (whatever role it
      // currently names) for a mentor role, or their mentee row for 'mentee'.
      // Never the other one — that's what used to clobber the mentee.
      const slot = role === 'mentee' ? { role: 'mentee' } : { role: { [Op.in]: MENTOR_CLAN_ROLES } };
      let membership = await models.ClanMembership.findOne({
        where: { clanId, userId, ...slot },
        order: [[sequelize.literal(`(status = 'active') DESC`)]], // prefer a live row over a removed one
        transaction
      });
      if (membership) {
        membership.role = role;
        membership.status = 'active';
        membership.leftAt = null;
        if (isNonProgrammeClan(clan)) { membership.enrollmentId = null; membership.joinedAt = new Date(); }
        // The level a candidate joins a round at decides their work.
        if (isPoolClan(clan) && role === 'mentee') membership.level = level;
        if (enrollmentId) membership.enrollmentId = enrollmentId;
        await membership.save({ transaction });
      } else {
        membership = await models.ClanMembership.create({
          clanId,
          userId,
          role,
          status: 'active',
          enrollmentId: enrollmentId || null,
          level: isPoolClan(clan) && role === 'mentee' ? level : null,
        }, { transaction });
      }

      // Keep the clan's lead_mentor pointer in sync when assigning a lead.
      if (role === 'lead_mentor' && clan.leadMentorId !== userId) {
        clan.leadMentorId = userId;
        await clan.save({ transaction });
      }

      // Placing a mentee in a clan IS their placement - make sure they have an
      // active enrollment in the clan's program so the mentee dashboard reflects
      // it and tasks (which require an enrollment) can be assigned to them.
      if (role === 'mentee') {
        /*
         * A selection round is a trial: its members are CANDIDATES, and nobody
         * in it is a mentee of the programme until they are selected and placed
         * out. So it stops here — no mentee profile, no enrollment.
         *
         * The profile is not a cosmetic difference. It is what
         * `authzService.isPoolCandidateOnly` reads, and creating one hands
         * somebody the whole mentee portal — community, announcements, the
         * directory — on the strength of having applied. They get it at
         * placement, which is the moment they actually become a mentee.
         */
        // Candidates stop here: no enrollment, and no profile (ensureCapability
        // above already declined to make one for a round).
        if (isPoolClan(clan)) return membership;

        // ...and a mentee profile, which is what points, badges and the
        // leaderboard hang off. Registration only creates one for somebody who
        // signed up AS a mentee, so a mentor placed in a clan as a learner had
        // a membership, an enrollment and a capability but no profile row, and
        // every /gamification/user/:id/* call answered 404 on their own You
        // screen. Created here for the same reason the enrollment is: this IS
        // the moment they become a mentee.
        await ensureMenteeProfile(userId, { transaction });

        // A standing clan has a profile but no enrollment: it outlived its
        // programme, so there is no programme left to enrol in.
        if (isNonProgrammeClan(clan)) return membership;
        let enrollment = await models.Enrollment.findOne({
          where: { menteeId: userId, programId: clan.programId },
          transaction
        });
        if (!enrollment) {
          enrollment = await models.Enrollment.create({
            menteeId: userId,
            programId: clan.programId,
            status: 'active',
            enrolledAt: new Date()
          }, { transaction });
        } else if (['rejected', 'dropped'].includes(enrollment.status)) {
          enrollment.status = 'active';
          await enrollment.save({ transaction });
        }
        if (membership.enrollmentId !== enrollment.id) {
          membership.enrollmentId = enrollment.id;
          await membership.save({ transaction });
        }
      }

      return membership;
    };
    let membership;
    if (outerTransaction) {
      membership = await place(outerTransaction);
      // Still inside the caller's open txn — wait for commit before badge work.
      this.reconcileClanMemberBadges({
        organizationId: clan.organizationId,
        clanId,
        userId,
        role,
      }, outerTransaction);
    } else {
      membership = await sequelize.transaction(async (transaction) => {
        const row = await place(transaction);
        this.reconcileClanMemberBadges({
          organizationId: clan.organizationId,
          clanId,
          userId,
          role,
        }, transaction);
        return row;
      });
    }

    /*
     * A round hands out the work for the level they joined at, once the
     * membership is committed. Best-effort on purpose: a membership with no
     * work yet is visible and fixable, a placement that rolled back because a
     * roadmap was missing is neither. A member with no level, or a level the
     * round has no rule for, gets nothing — and is told nothing.
     */
    if (isPoolClan(clan) && role === 'mentee' && !outerTransaction) {
      await require('./poolClanService').afterJoin(clanId, userId, { actorId: actor?.id || null });
    }

    // Audit who added whom — especially a co-mentor using mentee.add — so leads
    // and admins have an accountability trail. Internal/system placements pass
    // no actor and are intentionally not attributed here.
    if (actor) {
      await createAuditLog({
        userId: actor.id, action: 'CLAN_MEMBER_ADDED', entityType: 'Clan', entityId: clanId,
        newValues: { clanId, userId, role }
      }).catch(() => {});
    }

    /*
     * Hand the new mentee the clan's group chat.
     *
     * After the transaction, deliberately: it sends mail, and mail must not
     * hold a write open or be rolled back with it. It no-ops when the clan has
     * no link, and never throws — the placement is the thing that must stand.
     *
     * Only for an outer caller: when `outerTransaction` is set the membership
     * is not committed yet, and the standing-clan branch above has already
     * returned through its own path.
     */
    if (role === 'mentee' && !outerTransaction) {
      await clanGroupChat.notifyMenteeJoinedClan({ clanId, userId, membershipId: membership?.id || null });
    }

    return membership;
  }

  /**
   * Remove ONE role from a clan member, or (with no `role`) evict them entirely.
   * Removing a mentee-and-co-mentor's co-mentor role must not also unassign them
   * as a mentee — hence the role-scoped delete. Callers that mean "get this
   * person out of the clan" simply omit `role`.
   */
  async removeMember(clanId, userId, role = null) {
    const { Op } = require('sequelize');
    await clanLifecycleService.assertClanWritable(clanId);
    if (role && !CAPABILITY_FOR_CLAN_ROLE[role]) throw new ValidationError(`Invalid clan role: ${role}`);

    const memberships = await models.ClanMembership.findAll({
      where: { clanId, userId, ...(role ? { role } : {}) }
    });

    // A co-mentor / core-team member may instead (or also) be granted via the
    // scoped-RBAC RoleAssignment table. Revoke that here too — otherwise the IAM
    // grant keeps them a co-mentor and they'd reappear on the team after "remove".
    // Dropping only the 'mentee' role leaves any mentor grant alone.
    const grantRoles = role ? [role].filter((r) => r !== 'mentee') : ['co_mentor', 'core_team'];
    const revoked = grantRoles.length
      ? await models.RoleAssignment.destroy({
        where: { userId, scopeType: 'clan', scopeId: clanId, role: { [Op.in]: grantRoles } }
      })
      : 0;

    if (!memberships.length && !revoked) throw new NotFoundError('Membership not found');

    for (const membership of memberships) {
      membership.status = 'removed';
      membership.leftAt = new Date();
      await membership.save();
    }

    return memberships[0] || { clanId, userId, role, status: 'removed', source: 'role_assignment' };
  }

  /** The permission keys a lead/admin may toggle for a co-mentor (the defaults). */
  coMentorPermissionKeys() {
    return [...CO_MENTOR_PERMISSIONS];
  }

  /**
   * What the current user may do in THIS clan — clan-scoped, matches route guards.
   * Drives the mentor clan-team UI (so co-mentor "Add mentees" aligns with the API).
   */
  async getMyClanAccess(clanId, user) {
    const userId = user.id;
    const resource = await authzService.scopeOfClan(clanId);

    // Derive capabilities from authzService so this matches the route guards for
    // a co-mentor from ANY source — a team membership, a cross-clan cover, or an
    // IAM grant — not just a clan_memberships row. (A membership-only check here
    // would 403 a legitimate cover/IAM co-mentor that the API actually allows.)
    const canManageTeam = await authzService.can(user, P.CLAN_MANAGE_MEMBERS, resource);
    const canAddMentees = canManageTeam || await authzService.can(user, P.MENTEE_ADD, resource);
    const canViewMentees = await authzService.can(user, P.MENTEE_VIEW, resource);

    if (!canManageTeam && !canAddMentees && !canViewMentees) {
      throw new AuthorizationError('You are not a mentor of this clan');
    }

    // Prefer the real membership role; fall back to an inferred role for
    // cover/IAM co-mentors who hold capability without a membership row. A
    // dual-role member (mentee + co-mentor here) has several rows — this view is
    // the MENTOR one, so name their strongest role, never 'mentee'.
    const memberships = await models.ClanMembership.findAll({
      where: { clanId, userId, status: 'active' },
      attributes: ['role']
    });
    const role = strongestRole(memberships.map((m) => m.role))
      || (canManageTeam ? 'lead_mentor' : 'co_mentor');

    // The permissions this person actually holds HERE, resolved the same way the
    // route guards resolve them. The union endpoint cannot answer this: somebody
    // who leads one clan and co-mentors another holds `task.review` in the union
    // whether or not the second clan's lead revoked it, so a client gating on the
    // union offers a co-mentor a button the API is going to refuse.
    const permissions = [];
    await Promise.all(CO_MENTOR_PERMISSIONS.map(async (key) => {
      if (await authzService.can(user, key, resource)) permissions.push(key);
    }));

    const clan = await models.Clan.findByPk(clanId, { attributes: ['kind', 'frozenAt'] });
    const readOnly = isProgrammeClan(clan) && Boolean(clan?.frozenAt);
    const canEditAvatar = !readOnly && await avatarService.canEditAvatar(clanId, user);

    /**
     * Handing the mentees on is deliberately NOT suppressed by `readOnly`.
     *
     * A frozen cohort is exactly when a mentor needs it: the programme has
     * closed, they are not carrying on, and somebody else should pick these
     * people up. It also writes nothing to this clan - the mentees stay in it,
     * with their work, until another mentor actually takes them - so the
     * read-only guarantee is untouched.
     *
     * It used to ride on `canManageTeam`, which IS zeroed out by `readOnly`,
     * so the button vanished from the only clans it was written for.
     */
    const canHandOver = await authzService.can(user, P.MENTEE_TRANSFER, resource);

    return {
      role,
      canManageTeam: canManageTeam && !readOnly,
      canAddMentees: canAddMentees && !readOnly,
      canHandOver,
      canEditAvatar,
      readOnly,
      permissions: permissions.sort(),
    };
  }

  /**
   * Is `userId` a co-mentor of `clanId` via ANY path — team membership, an
   * accepted cross-clan cover, or an IAM role grant? This is what makes a
   * permission override legitimate (and is why the override is keyed by
   * clan+user, not by a single membership row).
   */
  async isCoMentorInClan(clanId, userId) {
    const membership = await models.ClanMembership.findOne({
      where: { clanId, userId, role: 'co_mentor', status: 'active' }, attributes: ['id']
    });
    if (membership) return true;

    if (models.CrossClanAssignment) {
      const cover = await models.CrossClanAssignment.findOne({
        where: { userId, toClanId: clanId, status: 'active' }, attributes: ['id']
      });
      if (cover) return true;
    }

    const grant = await models.RoleAssignment.findOne({
      where: { userId, role: 'co_mentor', scopeType: 'clan', scopeId: clanId }, attributes: ['id']
    });
    return Boolean(grant);
  }

  /** The permissions currently revoked for one co-mentor in a clan (the toggle state). */
  async getMemberPermissions(clanId, userId) {
    if (!(await this.isCoMentorInClan(clanId, userId))) {
      throw new ValidationError('That person is not a co-mentor of this clan');
    }
    const row = await models.ClanMemberPermission.findOne({ where: { clanId, userId }, attributes: ['denied'] });
    return { keys: [...CO_MENTOR_PERMISSIONS], denied: (row && row.denied) || [] };
  }

  /**
   * Fine-tune ONE co-mentor's permissions within a clan. A co-mentor starts with
   * every default permission; passing `denied` (a subset of the toggleable keys)
   * revokes exactly those for this person, in this clan only — no matter how they
   * became a co-mentor. An empty list restores full parity (the row is removed).
   *
   * Authorization (lead-mentor-of-this-clan OR admin) is enforced by the route's
   * `clan.manage_members @ clan` guard, which co-mentors deliberately don't hold.
   */
  async setMemberPermissions(clanId, userId, denied, actorId = null) {
    await clanLifecycleService.assertClanWritable(clanId);
    if (!(await this.isCoMentorInClan(clanId, userId))) {
      throw new ValidationError('That person is not a co-mentor of this clan');
    }

    // Keep only valid, toggleable keys — silently drop anything unknown so a
    // stale client can never deny a permission outside the co-mentor scope.
    const allowed = new Set(CO_MENTOR_PERMISSIONS);
    const cleaned = [...new Set((Array.isArray(denied) ? denied : []).filter((p) => allowed.has(p)))];

    if (!cleaned.length) {
      await models.ClanMemberPermission.destroy({ where: { clanId, userId } });
    } else {
      const [row, created] = await models.ClanMemberPermission.findOrCreate({
        where: { clanId, userId },
        defaults: { clanId, userId, denied: cleaned, updatedBy: actorId }
      });
      if (!created) {
        row.denied = cleaned;
        row.updatedBy = actorId;
        await row.save();
      }
    }

    await createAuditLog({
      userId: actorId, action: 'CO_MENTOR_PERMISSIONS_UPDATED', entityType: 'Clan', entityId: clanId,
      newValues: { clanId, userId, denied: cleaned }
    }).catch(() => {});

    return { clanId, userId, denied: cleaned };
  }

  /**
   * Reassign a mentee to a different clan (fix an accidental placement). Removes
   * their current mentee membership(s) and places them in `toClanId`.
   *   - Same program → keep the enrollment, and MIRROR the work across so the
   *     new clan is not empty (see below).
   *   - Different program → WIPE the old enrollment, its assigned tasks and
   *     matches (a clean transfer — "remove all prev links"), then create a
   *     fresh enrollment in the new clan's program.
   *
   * On a same-programme move the enrolment was kept and the tasks with it, which
   * reads like the work moves too. It does not: every clan-scoped query filters
   * `assigned_tasks.clan_id`, and that still named the clan they just left. So
   * the mentee arrived in an empty clan, the new mentor had nothing to review,
   * and the history was reachable from neither side — the same hole standing
   * clans had, with the same cause. It is closed the same way, with the same
   * mirror: the work is COPIED, so the old clan's record stays exactly as it
   * was and the certificates issued on it still read true.
   */
  async reassignMentee(menteeId, toClanId, actorId = null) {
    const { Op } = require('sequelize');
    await clanLifecycleService.assertClanWritable(toClanId);
    const toClan = await models.Clan.findByPk(toClanId, { attributes: ['id', 'programId', 'kind'] });
    if (!toClan) throw new NotFoundError('Target clan not found');
    // Transferring is a move between programme clans. Adding somebody to a
    // standing clan or a selection round is its own action, not a transfer.
    if (isNonProgrammeClan(toClan)) throw new ValidationError('Add mentees to this clan without transferring them');
    const mentee = await models.User.findByPk(menteeId, { attributes: ['id'] });
    if (!mentee) throw new NotFoundError('Mentee not found');

    // Paused counts, or the mentee is added to the target clan without ever
    // being removed from the old one — a transfer that silently leaves them in
    // two places. Moving a paused mentee is a normal thing to want to do.
    const oldMemberships = await models.ClanMembership.findAll({
      where: {
        userId: menteeId,
        role: 'mentee',
        status: { [Op.in]: VISIBLE_MEMBERSHIP_STATUSES }
      },
      include: [{ model: models.Clan, as: 'clan', attributes: ['id', 'programId'], required: true, where: { kind: 'cohort', frozenAt: null } }]
    });
    if (oldMemberships.some((m) => m.clanId === toClanId)) {
      throw new ValidationError('That mentee is already in this clan');
    }

    const wiped = [];
    await sequelize.transaction(async (transaction) => {
      for (const m of oldMemberships) {
        m.status = 'removed';
        m.leftAt = new Date();
        await m.save({ transaction });

        const crossProgram = m.clan && m.clan.programId !== toClan.programId;
        if (!crossProgram) continue;

        // Clean transfer: drop the old program's enrollment + everything on it.
        const enrollment = m.enrollmentId
          ? await models.Enrollment.findByPk(m.enrollmentId, { transaction })
          : await models.Enrollment.findOne({ where: { menteeId, programId: m.clan.programId }, transaction });
        if (enrollment) {
          await models.MentorMenteeMatch.update({ status: 'cancelled' }, { where: { enrollmentId: enrollment.id, status: 'active' }, transaction });
          await models.AssignedTask.destroy({ where: { enrollmentId: enrollment.id }, transaction });
          await enrollment.destroy({ transaction });
          wiped.push(enrollment.id);
        }
      }
    });

    // Place them in the new clan (creates/activates the enrollment in its program).
    await this.addMember(toClanId, { userId: menteeId, role: 'mentee' });

    /*
     * Bring the work across for a same-programme move. Nothing to bring when
     * the programme changed: the old enrolment and its tasks were just wiped
     * above, deliberately, because a different programme's roadmap would make
     * the copies meaningless.
     *
     * Idempotent on `continued_from_task_id`, so a mentee moved back and forth
     * accumulates one copy per clan rather than one per move. Not fatal if it
     * fails: the placement itself has already succeeded, and a mentee in the
     * right clan with no history is recoverable, whereas unwinding the move is
     * not.
     */
    const movedWithinProgram = oldMemberships.some((m) => m.clan && m.clan.programId === toClan.programId);
    let carried = null;
    if (movedWithinProgram) {
      try {
        const seat = await models.ClanMembership.findOne({
          where: { clanId: toClanId, userId: menteeId, role: 'mentee' }, attributes: ['enrollmentId'],
        });
        carried = await mirrorPriorWork(sequelize, {
          clanId: toClanId, menteeId, enrollmentId: seat?.enrollmentId || null,
        });
      } catch (error) {
        console.error('[reassignMentee] work mirror failed (the move stands):', error.message);
      }
    }

    await createAuditLog({
      userId: actorId, action: 'MENTEE_REASSIGNED', entityType: 'ClanMembership', entityId: toClanId,
      newValues: { menteeId, toClanId, fromClanIds: oldMemberships.map((m) => m.clanId), wipedEnrollments: wiped, carried }
    }).catch(() => {});

    return { reassigned: true, toClanId, movedFrom: oldMemberships.map((m) => m.clanId), wipedEnrollments: wiped, carried };
  }

  /**
   * People who can be pulled into a clan AS A MENTEE, for the add-member picker.
   *
   * Anyone already an active mentee of THIS clan is omitted — adding them here
   * is a no-op. People placed in OTHER clans are returned first (annotated) so
   * they can be added here as a second membership and are not lost to the
   * unassigned-user cap. `includePlaced` still controls whether platform admins
   * appear (admin picker only). Reassign/transfer remains a separate action.
   */
  async listAvailableMembers({ q, clanId = null, includePlaced = false } = {}) {
    const { Op } = require('sequelize');
    const selectedClan = clanId && await models.Clan.findByPk(clanId);
    if (isNonProgrammeClan(selectedClan)) {
      const current = await models.ClanMembership.findAll({ where: { clanId, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } }, attributes: ['userId'] });
      // Anybody in the workspace may learn in a standing clan or a round — a
      // mentor included. This used to list only people who already had a
      // mentee profile, so a mentor could be added as a co-mentor but never
      // found as a mentee. `addMember` makes the profile when they join.
      const workspaceMembers = await models.OrganizationMembership.findAll({ where: { organizationId: selectedClan.organizationId, status: 'active' }, attributes: ['userId'] });
      const already = new Set(current.map(m => m.userId));
      const ids = [...new Set(workspaceMembers.map(m => m.userId))].filter(id => id && !already.has(id));
      const where = { id: { [Op.in]: ids }, status: 'active' };
      if (q?.trim()) where[Op.or] = ['firstName', 'lastName', 'email'].map(key => ({ [key]: { [Op.iLike]: `%${q.trim()}%` } }));
      const users = await models.User.findAll({ where, attributes: ['id', 'firstName', 'lastName', 'email', 'role'], order: [['firstName', 'ASC']], limit: 100 });
      return users.map(u => ({ ...u.toJSON(), name: `${u.firstName} ${u.lastName}` }));
    }
    const placements = await models.ClanMembership.findAll({
      where: { status: { [Op.in]: ['active', 'paused'] }, role: 'mentee' },
      attributes: ['userId', 'clanId'],
      include: [{ model: models.Clan, as: 'clan', attributes: ['id', 'name'] }],
    });
    // Prefer a placement that is NOT this clan, so the annotation names "elsewhere".
    const placedBy = new Map();
    placements.forEach((m) => {
      if (!m.userId) return;
      if (clanId && m.clanId === clanId) return;
      if (!placedBy.has(m.userId)) placedBy.set(m.userId, { clanId: m.clanId, clanName: m.clan?.name || 'another clan' });
    });
    const hereIds = clanId
      ? placements.filter((m) => m.clanId === clanId).map((m) => m.userId).filter(Boolean)
      : [];
    const excludeIds = new Set(hereIds);
    const placedElsewhereIds = [...placedBy.keys()].filter((id) => !excludeIds.has(id));

    const attributes = ['id', 'firstName', 'lastName', 'email', 'role'];
    const nameFilter = (q && q.trim())
      ? (() => {
        const like = { [Op.iLike]: `%${q.trim()}%` };
        return { [Op.or]: [{ firstName: like }, { lastName: like }, { email: like }] };
      })()
      : null;

    const baseWhere = { status: 'active' };
    if (!includePlaced) baseWhere.role = { [Op.ne]: 'admin' };

    // Other-clan mentees first, uncapped by the unassigned-user page size, so
    // Omar adding to Node Guild still sees Aisha's MERN Fellows (and vice versa).
    const elsewhereWhere = { ...baseWhere };
    if (placedElsewhereIds.length) elsewhereWhere.id = { [Op.in]: placedElsewhereIds };
    if (nameFilter) elsewhereWhere[Op.and] = [nameFilter];
    const otherClanMentees = placedElsewhereIds.length
      ? await models.User.findAll({
        where: elsewhereWhere,
        attributes,
        order: [['firstName', 'ASC']],
        limit: 200,
      })
      : [];

    const seen = new Set(otherClanMentees.map((u) => u.id));
    const restExclude = [...excludeIds, ...seen];
    const restWhere = { ...baseWhere };
    if (restExclude.length) restWhere.id = { [Op.notIn]: restExclude };
    if (nameFilter) restWhere[Op.and] = [nameFilter];
    const rest = await models.User.findAll({
      where: restWhere,
      attributes,
      order: [['firstName', 'ASC']],
      limit: 50,
    });

    return [...otherClanMentees, ...rest].map((u) => {
      const placed = placedBy.get(u.id) || null;
      return {
        id: u.id,
        name: `${u.firstName} ${u.lastName}`.trim() || u.email,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        placedClanId: placed ? placed.clanId : null,
        placedClanName: placed ? placed.clanName : null,
        blockedReason: u.role === 'admin' ? 'admin' : null,
      };
    });
  }

  /**
   * Candidates a lead/admin can add to THIS clan as a co-mentor / core-team
   * member: ANY active user (mentor OR mentee — anyone can co-mentor) who isn't
   * already an active member here. This is the single, consistent picker source
   * for both the admin and the mentor "add to team" UIs.
   */
  async listCandidates(clanId, { q } = {}) {
    const { Op } = require('sequelize');
    // Exclude only people who ALREADY hold a mentor role in this clan (lead/co/
    // core) — keep this clan's MENTEES in the list so they can be promoted to
    // co-mentor, and of course include everyone outside the clan.
    const mentors = await models.ClanMembership.findAll({
      where: { clanId, status: 'active', role: { [Op.in]: MENTOR_CLAN_ROLES } },
      attributes: ['userId']
    });
    const excludeIds = [...new Set(mentors.map((m) => m.userId).filter(Boolean))];

    const where = { status: 'active' };
    if (excludeIds.length) where.id = { [Op.notIn]: excludeIds };
    if (q && q.trim()) {
      const like = { [Op.iLike]: `%${q.trim()}%` };
      where[Op.and] = [{ [Op.or]: [{ firstName: like }, { lastName: like }, { email: like }] }];
    }
    const users = await models.User.findAll({
      where,
      attributes: ['id', 'firstName', 'lastName', 'email', 'role', 'profilePictureUrl'],
      order: [['firstName', 'ASC']],
      limit: 25
    });
    return users.map((u) => ({
      id: u.id, firstName: u.firstName, lastName: u.lastName,
      name: `${u.firstName} ${u.lastName}`.trim() || u.email,
      email: u.email, role: u.role, profilePictureUrl: u.profilePictureUrl || null
    }));
  }

  /**
   * Lead mentor invites a new person straight into their clan as a mentee.
   * Reuses the registration-invite flow, pre-scoped to the clan + its program.
   */
  async inviteToClan(clanId, email, invitedBy) {
    if (!email || !email.trim()) throw new ValidationError('Email is required');
    const clan = await models.Clan.findByPk(clanId);
    if (!clan) throw new NotFoundError('Clan not found');
    // Standing invites reuse the same registration-invite path; addMember keeps
    // enrollmentId null for standing so completed-cohort enrollments stay untouched.
    if (clan.frozenAt && isProgrammeClan(clan)) throw new ValidationError('This completed cohort clan is read-only');
    const adminService = require('./adminService');
    return adminService.createRegistrationInvite(
      { email: email.trim(), role: 'mentee', clanId, programId: clan.programId },
      invitedBy
    );
  }

  async getMembershipsForUser(userId) {
    const { Op } = require('sequelize');
    const direct = await models.ClanMembership.findAll({
      where: { userId, status: { [Op.in]: ['active', 'paused'] } },
      include: [{
        model: models.Clan, as: 'clan',
        attributes: ['id', 'name', 'avatarUrl', 'programId', 'status', 'kind', 'frozenAt'],
        // The programme's name, for the clan picker's second line. A clan name
        // alone ("Core Team 2026") does not say which programme it belongs to,
        // and once somebody is in clans from two programmes that is the first
        // thing they need to tell them apart.
        include: [{ model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status'], required: false }],
      }],
      order: [['joinedAt', 'DESC']]
    });
    /*
     * A candidate's selection round is NOT one of their clans.
     *
     * It is a clan in every other sense, but the learner workspace asks a
     * different question of a clan than a round: the clan home is built on an
     * enrollment, a mentor and a roadmap, and a candidate has none of those
     * until they are selected. The round scope exists for exactly that, and
     * `poolCandidateService.myPools` is what fills it.
     *
     * Only the MENTEE side is held back. A mentor's round is one of their
     * clans, because reviewing it is the same job as reviewing any other.
     */
    const out = direct
      .map((m) => m.toJSON())
      .filter((m) => !(m.role === 'mentee' && isPoolClan(m.clan)));
    const seen = new Set(out.map((m) => m.clanId));

    // Clans the user mentors via a scoped-RBAC grant (Roles & Access) but has no
    // clan_memberships row for — so an IAM-granted co-mentor still sees their clan
    // on the Clan Team page, matching the permissions they actually hold.
    const grants = await models.RoleAssignment.findAll({
      where: { userId, scopeType: 'clan', role: { [Op.in]: ['lead_mentor', 'co_mentor', 'core_team'] } },
      attributes: ['id', 'role', 'scopeId'],
    });
    const missingClanIds = [...new Set(grants.filter((g) => g.scopeId && !seen.has(g.scopeId)).map((g) => g.scopeId))];
    if (missingClanIds.length) {
      const clans = await models.Clan.findAll({
        where: { id: { [Op.in]: missingClanIds } },
        attributes: ['id', 'name', 'avatarUrl', 'programId', 'status', 'kind', 'frozenAt'],
        include: [{ model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status'], required: false }],
      });
      const clanById = new Map(clans.map((c) => [c.id, c.toJSON()]));
      for (const g of grants) {
        if (!g.scopeId || seen.has(g.scopeId)) continue;
        const clan = clanById.get(g.scopeId);
        if (!clan) continue;
        seen.add(g.scopeId);
        out.push({ id: `ra-${g.id}`, userId, clanId: g.scopeId, role: g.role, status: 'active', source: 'role_assignment', clan });
      }
    }
    return out;
  }

  /**
   * Programs a mentor is responsible for (leads or co-mentors), each with the
   * clans they run inside it and roster counts. Powers the mentor "My Programs"
   * view - mentors only ever see programs/clans they're actually assigned to.
   */
  async getMentorPrograms(userId) {
    const memberships = await models.ClanMembership.findAll({
      where: { userId, role: ['lead_mentor', 'co_mentor'], status: 'active' },
      include: [{
        model: models.Clan,
        as: 'clan',
        where: { kind: 'cohort' },
        attributes: ['id', 'name', 'programId', 'status'],
        include: [
          { model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status', 'visibility', 'description'] },
          { model: models.ClanMembership, as: 'memberships', required: false, where: { status: 'active' }, attributes: ['id', 'role'] }
        ]
      }]
    });

    const programs = new Map();
    for (const m of memberships) {
      const clan = m.clan;
      if (!clan) continue;
      const program = clan.program;
      const pid = program?.id || 'unassigned';
      if (!programs.has(pid)) {
        programs.set(pid, {
          id: pid,
          name: program?.name || 'Unassigned',
          pictureUrl: program?.pictureUrl || null,
          status: program?.status || null,
          visibility: program?.visibility || null,
          description: program?.description || null,
          clans: []
        });
      }
      const ms = clan.memberships || [];
      programs.get(pid).clans.push({
        id: clan.id,
        name: clan.name,
        myRole: m.role,
        menteeCount: ms.filter((x) => x.role === 'mentee').length,
        mentorCount: ms.filter((x) => ['lead_mentor', 'co_mentor'].includes(x.role)).length
      });
    }

    return [...programs.values()].map((p) => ({
      ...p,
      clanCount: p.clans.length,
      menteeCount: p.clans.reduce((s, c) => s + c.menteeCount, 0)
    }));
  }

  /**
   * ONE program the mentor runs, with each of their clans' full rosters.
   *
   * The page used to fetch the program list and then GET /clans/:id once per
   * clan, so a twenty-clan program fired twenty-one requests in a burst. Same
   * scoping as getMentorPrograms: only clans this user actually mentors.
   */
  async getMentorProgramDetail(userId, programId) {
    const { Op } = require('sequelize');

    const memberships = await models.ClanMembership.findAll({
      where: { userId, role: ['lead_mentor', 'co_mentor'], status: 'active' },
      include: [{
        model: models.Clan,
        as: 'clan',
        attributes: ['id', 'name', 'avatarUrl', 'programId', 'status'],
        where: { programId, kind: 'cohort' },
        required: true,
        include: [
          { model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status', 'visibility', 'description'] },
          {
            model: models.ClanMembership,
            as: 'memberships',
            required: false,
            where: { status: { [Op.in]: VISIBLE_MEMBERSHIP_STATUSES } },
            attributes: ['id', 'role', 'status'],
            include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'profilePictureUrl'] }]
          }
        ]
      }]
    });

    if (!memberships.length) return null;

    const program = memberships[0].clan.program;
    const clans = memberships.map((m) => {
      const clan = m.clan;
      const mentees = [];
      const coMentors = [];
      for (const row of clan.memberships || []) {
        if (!row.user) continue;
        const person = {
          id: row.user.id,
          firstName: row.user.firstName,
          lastName: row.user.lastName,
          email: row.user.email,
          profilePictureUrl: row.user.profilePictureUrl,
          role: row.role,
          status: row.status
        };
        if (row.role === 'mentee') mentees.push(person);
        else coMentors.push(person);
      }
      return { id: clan.id, name: clan.name, avatarUrl: clan.avatarUrl || null, myRole: m.role, mentees, coMentors };
    });

    return {
      program: {
        id: program?.id || programId,
        name: program?.name || 'Unassigned',
        pictureUrl: program?.pictureUrl || null,
        status: program?.status || null,
        visibility: program?.visibility || null,
        description: program?.description || null
      },
      clans
    };
  }
}

module.exports = new ClanService();
