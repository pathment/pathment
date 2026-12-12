'use strict';

/**
 * Move the mentees of some clans into another clan of the same programme, with
 * their work — the operator's version of what happens when a cohort clan
 * carries on as a standing clan. Used by the handover pool's "Move clans"
 * (clanMoveService) and by scripts/merge-clans-into-clan.js.
 *
 * Sources: standing or cohort clans (never a selection round). A frozen cohort
 * clan is a finished programme's record, so its mentees are copied out but
 * their seat and their work there are left exactly as they are.
 * Target: an active standing clan, or a live cohort clan of an open programme
 * (work copied into a cohort clan hangs off the mentee's enrolment, as the
 * mirror requires).
 *
 * It joins each mentee through the SAME code a standing clan uses on every
 * join (`clanService.addMember` + `mirrorPriorWork`), so a moved mentee is
 * indistinguishable from one a mentor added by hand. On top of that it closes
 * the gaps a standing → standing move has that a cohort → standing move does
 * not, because the source clans here are still live rather than frozen:
 *
 *   - Submission ATTACHMENTS. The mirror copies submissions but not their
 *     files, so a copied submission read as text-only. Files are found by
 *     walking each copy's chain back to the submission that has them.
 *   - Linear-roadmap progress, the daily log and the mentee's schedule. All
 *     three are stored per clan, so without a copy the mentee's roadmap view,
 *     log history and routine are empty in the new clan. Daily-log task ids
 *     are re-pointed onto the copies.
 *   - The unfinished originals. A frozen cohort clan cannot be worked in, a
 *     live standing clan can: its submitted tasks would sit in the mentor's
 *     queue next to the copies, and its due dates would remind the mentee
 *     twice. Each original whose work now has a copy in the target is
 *     cancelled with a reason that says where it went. Finished work in the
 *     old clan is never touched, so its record reads exactly as before.
 *   - The old membership is ended, so the mentee is in one clan.
 *
 * Quiz, interview and course tasks are not mirrored (their attempt state lives
 * in their own tables); they are left live where they are and reported.
 *
 * One transaction per mentee: a mentee either moves with everything or not at
 * all. Idempotent: re-running skips anyone already moved and anything already
 * copied. With `dry` each mentee's transaction is rolled back instead of
 * committed, so the report is exactly what the real run would do.
 *
 * Raw SQL here is tenant-scoped explicitly (`organization_id = :org`) because
 * the ORM's workspace hook does not reach it.
 */

const { Op } = require('sequelize');
const { sequelize, models } = require('../db');
const clanService = require('./clanService');
const clanGroupChat = require('./clanGroupChat');
const { mirrorPriorWork, ATTEMPT_BACKED } = require('./standingWorkMirror');
const { isStandingClan, isProgrammeClan, isPoolClan } = require('../config/clanKinds');
const { createAuditLog } = require('../utils/auditContext');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');

const LIVE_TASK = ['not_started', 'assigned', 'in_progress', 'submitted', 'revision_needed'];
const PLACED = ['active', 'paused'];
const MENTOR_ROLES = ['lead_mentor', 'co_mentor'];

class DryRunRollback extends Error {}

const fullName = (u) => (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email : '?');

/** Can people be moved INTO this clan? Returns why not, or null. */
function targetProblem(clan) {
  if (isPoolClan(clan)) return `${clan.name} is a selection round, not a clan to move people into`;
  if (clan.status !== 'active') return `${clan.name} is ${clan.status}, not active`;
  if (isStandingClan(clan)) return null;
  if (isProgrammeClan(clan) && clan.frozenAt) return `${clan.name} is a finished programme's clan and is read-only`;
  if (clan.program?.closedAt) return `${clan.name}'s programme has closed`;
  return null;
}

/** Who and what would move. Reads only. `menteeIds` narrows it to a chosen few. */
async function plan({ fromClanIds, toClanId, menteeIds = null }) {
  if (!toClanId || !Array.isArray(fromClanIds) || !fromClanIds.length) {
    throw new ValidationError('Name a target clan and at least one source clan');
  }
  const sources = [...new Set(fromClanIds)];
  if (sources.includes(toClanId)) throw new ValidationError('A clan cannot be merged into itself');

  const toClan = await models.Clan.findByPk(toClanId, {
    include: [{ model: models.Program, as: 'program', attributes: ['id', 'name', 'closedAt'], required: false }],
  });
  if (!toClan) throw new NotFoundError('Target clan not found');
  const problem = targetProblem(toClan);
  if (problem) throw new ValidationError(problem);

  const fromClans = await models.Clan.findAll({ where: { id: { [Op.in]: sources } } });
  if (fromClans.length !== sources.length) throw new NotFoundError('A source clan was not found');
  for (const c of fromClans) {
    if (isPoolClan(c)) throw new ValidationError(`${c.name} is a selection round — place its candidates instead`);
    if (c.organizationId !== toClan.organizationId) throw new ValidationError(`${c.name} is in another workspace`);
    // The mirror only carries work within one programme; a cross-programme
    // move would silently arrive empty.
    if (c.programId !== toClan.programId) throw new ValidationError(`${c.name} is in another programme`);
  }

  const chosen = Array.isArray(menteeIds) && menteeIds.length ? new Set(menteeIds) : null;
  const seats = await models.ClanMembership.findAll({
    where: {
      clanId: { [Op.in]: sources }, role: 'mentee', status: { [Op.in]: PLACED },
      ...(chosen ? { userId: { [Op.in]: [...chosen] } } : {}),
    },
    include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email', 'status'] }],
    order: [['joinedAt', 'ASC']],
  });
  const byUser = new Map();
  for (const s of seats) {
    const row = byUser.get(s.userId) || { userId: s.userId, name: fullName(s.user), userStatus: s.user?.status, seats: [] };
    row.seats.push({ clanId: s.clanId, status: s.status });
    byUser.set(s.userId, row);
  }
  // A frozen cohort clan is a record: copied FROM, never ended or retired.
  const live = new Set(fromClans.filter((c) => !(isProgrammeClan(c) && c.frozenAt)).map((c) => c.id));
  const mentees = [...byUser.values()].map((m) => ({
    ...m,
    fromClanIds: m.seats.map((s) => s.clanId),
    liveFromClanIds: m.seats.map((s) => s.clanId).filter((id) => live.has(id)),
    // Paused everywhere they were → paused here too. Active anywhere → active.
    paused: m.seats.every((s) => s.status === 'paused'),
  }));

  // The mentors who set this work. On the target's team, the copies keep them
  // as the mentor (and in their review queue); off it, everything would be
  // re-pointed at the target's lead.
  const onTarget = await models.ClanMembership.findAll({
    where: { clanId: toClanId, role: { [Op.in]: [...MENTOR_ROLES, 'core_team'] }, status: 'active' },
    attributes: ['userId'],
  });
  const already = new Set([toClan.leadMentorId, ...onTarget.map((m) => m.userId)].filter(Boolean));
  const mentorSeats = await models.ClanMembership.findAll({
    where: { clanId: { [Op.in]: sources }, role: { [Op.in]: MENTOR_ROLES }, status: 'active' },
    include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'email'] }],
  });
  const mentors = [];
  for (const m of mentorSeats) {
    if (already.has(m.userId) || mentors.some((x) => x.userId === m.userId)) continue;
    mentors.push({ userId: m.userId, name: fullName(m.user) });
  }

  return { toClan, fromClans, mentees, mentors };
}

/** Attachments of the submissions the mirror copied, found up each copy's chain. */
async function carryFiles({ org, toClanId, menteeId, transaction }) {
  const [rows] = await sequelize.query(`
    WITH RECURSIVE up AS (
      SELECT c.id AS copy_id, c.continued_from_task_id AS anc, 1 AS depth
        FROM assigned_tasks c
       WHERE c.clan_id = :to AND c.mentee_id = :menteeId AND c.organization_id = :org
         AND c.continued_from_task_id IS NOT NULL
      UNION ALL
      SELECT up.copy_id, a.continued_from_task_id, up.depth + 1
        FROM up JOIN assigned_tasks a ON a.id = up.anc
       WHERE a.continued_from_task_id IS NOT NULL AND up.depth < 25
    )
    INSERT INTO task_submission_files
      (id, organization_id, submission_id, file_name, file_url, file_type, file_size_bytes, uploaded_at)
    SELECT gen_random_uuid(), pick.organization_id, pick.copy_sub, pick.file_name, pick.file_url,
           pick.file_type, pick.file_size_bytes, pick.uploaded_at
      FROM (
        SELECT DISTINCT ON (cs.id, f.file_url)
               cs.id AS copy_sub, f.organization_id, f.file_name, f.file_url, f.file_type, f.file_size_bytes, f.uploaded_at
          FROM up
          JOIN task_submissions cs ON cs.assigned_task_id = up.copy_id
          JOIN task_submissions os ON os.assigned_task_id = up.anc AND os.version = cs.version
          JOIN task_submission_files f ON f.submission_id = os.id
         WHERE f.organization_id = :org
         ORDER BY cs.id, f.file_url, up.depth
      ) pick
     WHERE NOT EXISTS (
       SELECT 1 FROM task_submission_files x WHERE x.submission_id = pick.copy_sub AND x.file_url = pick.file_url
     )
    RETURNING id`, { replacements: { org, to: toClanId, menteeId }, transaction });
  return rows.length;
}

/** Linear-roadmap progress — the furthest point reached across the old clans. */
async function carryRoadmapProgress({ org, fromClanIds, toClanId, menteeId, enrollmentId = null, transaction }) {
  const [rows] = await sequelize.query(`
    INSERT INTO roadmap_progress
      (id, roadmap_id, mentee_id, enrollment_id, current_step, slot, completed, started_at, created_at, updated_at, clan_id, organization_id)
    SELECT gen_random_uuid(), p.roadmap_id, p.mentee_id, CAST(:enrollmentId AS UUID), p.current_step, p.slot, p.completed, p.started_at,
           p.created_at, NOW(), :to, p.organization_id
      FROM (
        SELECT DISTINCT ON (roadmap_id) * FROM roadmap_progress
         WHERE organization_id = :org AND mentee_id = :menteeId AND clan_id IN (:from)
         ORDER BY roadmap_id, completed DESC, current_step DESC, updated_at DESC
      ) p
     WHERE NOT EXISTS (
       SELECT 1 FROM roadmap_progress x
        WHERE x.organization_id = :org AND x.roadmap_id = p.roadmap_id AND x.mentee_id = p.mentee_id AND x.clan_id = :to
     )
    RETURNING id`, { replacements: { org, from: fromClanIds, to: toClanId, menteeId, enrollmentId }, transaction });
  return rows.length;
}

/** The daily log, with the task ids it ticked re-pointed onto the copies. */
async function carryDailyLog({ org, fromClanIds, toClanId, menteeId, transaction }) {
  const [rows] = await sequelize.query(`
    INSERT INTO daily_log_entries
      (id, mentee_id, date_key, tasks_done, slots_done, note, logged_at, created_at, updated_at, clan_id, organization_id)
    SELECT gen_random_uuid(), d.mentee_id, d.date_key,
           COALESCE(ARRAY(
             SELECT COALESCE(
               (SELECT c.id FROM assigned_tasks c
                 WHERE c.continued_from_task_id = u.x AND c.clan_id = :to AND c.organization_id = :org
                 LIMIT 1),
               u.x)
               FROM unnest(d.tasks_done) WITH ORDINALITY AS u(x, i) ORDER BY u.i
           ), '{}'),
           d.slots_done, d.note, d.logged_at, d.created_at, NOW(), :to, d.organization_id
      FROM (
        SELECT DISTINCT ON (date_key) * FROM daily_log_entries
         WHERE organization_id = :org AND mentee_id = :menteeId AND clan_id IN (:from)
         ORDER BY date_key, updated_at DESC
      ) d
     WHERE NOT EXISTS (
       SELECT 1 FROM daily_log_entries x
        WHERE x.organization_id = :org AND x.mentee_id = d.mentee_id AND x.date_key = d.date_key AND x.clan_id = :to
     )
    RETURNING id`, { replacements: { org, from: fromClanIds, to: toClanId, menteeId }, transaction });
  return rows.length;
}

/** Their routine: one schedule per mentee per clan, the most recent one. */
async function carrySchedule({ org, fromClanIds, toClanId, menteeId, transaction }) {
  const [rows] = await sequelize.query(`
    INSERT INTO mentee_schedules
      (id, mentee_id, template_id, schedule, assigned_by, assigned_at, timezone, created_at, updated_at, clan_id, organization_id)
    SELECT gen_random_uuid(), s.mentee_id, s.template_id, s.schedule, s.assigned_by, s.assigned_at, s.timezone,
           s.created_at, NOW(), :to, s.organization_id
      FROM (
        SELECT * FROM mentee_schedules
         WHERE organization_id = :org AND mentee_id = :menteeId AND clan_id IN (:from)
         ORDER BY updated_at DESC LIMIT 1
      ) s
     WHERE NOT EXISTS (
       SELECT 1 FROM mentee_schedules x
        WHERE x.organization_id = :org AND x.mentee_id = s.mentee_id AND x.clan_id = :to
     )
    RETURNING id`, { replacements: { org, from: fromClanIds, to: toClanId, menteeId }, transaction });
  return rows.length;
}

/**
 * Cancel the unfinished originals whose work now lives in the target — matched
 * by task chain, the same way the mirror decides what is "the same work".
 * Returns what was cancelled and its previous status, for the backup.
 */
async function retireOriginals({ org, fromClanIds, toClanId, menteeId, reason, transaction }) {
  const [rows] = await sequelize.query(`
    WITH RECURSIVE mine AS (
      SELECT id, continued_from_task_id, clan_id FROM assigned_tasks
       WHERE mentee_id = :menteeId AND organization_id = :org
    ), chain AS (
      SELECT m.id, m.id AS root FROM mine m
       WHERE m.continued_from_task_id IS NULL
          OR NOT EXISTS (SELECT 1 FROM mine p WHERE p.id = m.continued_from_task_id)
      UNION ALL
      SELECT m.id, c.root FROM mine m JOIN chain c ON m.continued_from_task_id = c.id
    ), carried AS (
      SELECT DISTINCT ch.root FROM chain ch JOIN mine m ON m.id = ch.id WHERE m.clan_id = :to
    ), before AS (
      SELECT t.id, t.status FROM assigned_tasks t
        JOIN chain ch ON ch.id = t.id
       WHERE t.clan_id IN (:from) AND t.status IN (:live)
         AND ch.root IN (SELECT root FROM carried)
    )
    UPDATE assigned_tasks t
       SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = :reason, updated_at = NOW()
      FROM before b
     WHERE t.id = b.id
    RETURNING t.id, b.status AS previous_status`,
  { replacements: { org, from: fromClanIds, to: toClanId, menteeId, live: LIVE_TASK, reason }, transaction });
  return rows;
}

/** Unfinished quiz / interview / course work the mirror cannot carry. */
async function leftBehind({ org, fromClanIds, menteeId, transaction }) {
  const [[row]] = await sequelize.query(`
    SELECT COUNT(*)::int AS n FROM assigned_tasks t
      LEFT JOIN roadmap_tasks rt ON rt.id = t.roadmap_task_id
     WHERE t.organization_id = :org AND t.mentee_id = :menteeId AND t.clan_id IN (:from)
       AND t.status IN (:live)
       AND COALESCE(t.type_override, rt.type, '') IN ${ATTEMPT_BACKED}`,
  { replacements: { org, from: fromClanIds, menteeId, live: LIVE_TASK }, transaction });
  return row.n;
}

/**
 * Run the move. `dry` rolls everything back at the end.
 * `withMentors` adds the source clans' mentors to the target as co-mentors
 * first, so the copies stay with the mentor who set the work.
 */
async function merge({
  fromClanIds, toClanId, menteeIds = null, dry = false, withMentors = true, actorId = null,
  log = () => {}, onProgress = null, message = null, notify = true,
}) {
  const p = await plan({ fromClanIds, toClanId, menteeIds });
  const { toClan } = p;
  const org = toClan.organizationId;
  const reason = `Moved to ${toClan.name} — this work continues there`;
  const report = { dry, toClan: { id: toClan.id, name: toClan.name }, mentorsAdded: [], mentees: [], failed: [], backup: { memberships: [], cancelledTasks: [] } };
  const toCohort = !isStandingClan(toClan);
  const touchedEnrollments = new Set();

  const addMentors = async (t) => {
    for (const m of p.mentors) {
      await clanService.addMember(toClanId, { userId: m.userId, role: 'co_mentor' }, null, { transaction: t });
    }
  };

  /*
   * Every transaction is ONE mentee, and short: this runs against a live
   * database, and a long transaction would hold these mentees' rows locked
   * while they are trying to work. A dry run is the same per-mentee
   * transaction, rolled back — with the mentors added inside it first, so the
   * copies are attributed exactly as the real run will attribute them.
   */
  const step = async (fn) => {
    if (!dry) return sequelize.transaction(fn);
    let out;
    try {
      await sequelize.transaction(async (t) => {
        if (withMentors) await addMentors(t);
        out = await fn(t);
        throw new DryRunRollback();
      });
    } catch (error) {
      if (!(error instanceof DryRunRollback)) throw error;
    }
    return out;
  };

  const run = async () => {
    if (withMentors) {
      if (!dry) await sequelize.transaction(addMentors);
      report.mentorsAdded.push(...p.mentors);
      for (const m of p.mentors) log(`  + co-mentor ${m.name}`);
    }

    for (const m of p.mentees) {
      try {
        const row = await step(async (t) => {
          const seat = await models.ClanMembership.findOne({
            where: { clanId: toClanId, userId: m.userId, role: 'mentee', status: { [Op.in]: PLACED } }, transaction: t,
          });
          let membership = seat;
          if (!membership) {
            membership = await clanService.addMember(toClanId, { userId: m.userId, role: 'mentee' }, null, { transaction: t });
          }
          if (m.paused && membership.status !== 'paused') {
            membership.status = 'paused';
            await membership.save({ transaction: t });
          }

          // Work in a cohort clan hangs off the enrolment addMember just made or reused.
          const enrollmentId = toCohort ? membership.enrollmentId || null : null;
          const args = { org, fromClanIds: m.fromClanIds, toClanId, menteeId: m.userId, enrollmentId, transaction: t };
          const work = await mirrorPriorWork(sequelize, { clanId: toClanId, menteeId: m.userId, enrollmentId, transaction: t });
          const files = await carryFiles(args);
          const roadmaps = await carryRoadmapProgress(args);
          const logs = await carryDailyLog(args);
          const schedule = await carrySchedule(args);
          // Only a clan that is still live has originals to retire and a seat to end.
          const liveArgs = { ...args, fromClanIds: m.liveFromClanIds };
          const cancelled = m.liveFromClanIds.length ? await retireOriginals({ ...liveArgs, reason }) : [];
          const behind = m.liveFromClanIds.length ? await leftBehind(liveArgs) : 0;

          const oldSeats = m.liveFromClanIds.length ? await models.ClanMembership.findAll({
            where: { clanId: { [Op.in]: m.liveFromClanIds }, userId: m.userId, role: 'mentee', status: { [Op.in]: PLACED } },
            transaction: t,
          }) : [];
          for (const s of oldSeats) {
            report.backup.memberships.push({ id: s.id, clanId: s.clanId, userId: s.userId, status: s.status, leftAt: s.leftAt });
            s.status = 'removed';
            s.leftAt = new Date();
            await s.save({ transaction: t });
          }
          report.backup.cancelledTasks.push(...cancelled.map((c) => ({ ...c, menteeId: m.userId })));

          if (enrollmentId) touchedEnrollments.add(enrollmentId);
          return {
            userId: m.userId, name: m.name, from: m.fromClanIds, alreadyIn: Boolean(seat), paused: m.paused,
            membershipId: membership.id,
            tasks: work.tasks, submissions: work.submissions, feedback: work.feedback, progressEntries: work.progress,
            files, roadmaps, logs, schedule, cancelled: cancelled.length, leftBehind: behind,
          };
        });
        report.mentees.push(row);
        log(`  ✓ ${row.name}: ${row.tasks} tasks, ${row.submissions} submissions, ${row.files} files, ${row.roadmaps} roadmaps, ${row.logs} log days, ${row.cancelled} originals retired${row.leftBehind ? `, ${row.leftBehind} quiz/interview/course left` : ''}`);
      } catch (error) {
        report.failed.push({ userId: m.userId, name: m.name, error: error.message });
        log(`  ✗ ${m.name}: ${error.message}`);
      }
      if (onProgress) {
        await Promise.resolve(onProgress({ done: report.mentees.length + report.failed.length, total: p.mentees.length, failed: report.failed.length }))
          .catch(() => {});
      }
    }
  };

  await run();
  if (dry) return report;

  // A cohort clan's progress figures are kept on the enrolment.
  if (touchedEnrollments.size) {
    const taskService = require('./taskService');
    for (const id of touchedEnrollments) {
      await taskService.updateEnrollmentTaskStats(id).catch(() => {});
    }
  }

  // After commit: each mentee who moved is told where, why (`message`, or the
  // standard reason) and how to join the new clan's WhatsApp group. One email,
  // in place of the plain group-chat invite. Somebody already in the target
  // did not move and hears nothing.
  const nameOf = new Map(p.fromClans.map((c) => [c.id, c.name]));
  for (const row of report.mentees) {
    if (!row.alreadyIn && notify) {
      await clanGroupChat.notifyMenteeMovedClan({
        clanId: toClanId, userId: row.userId, membershipId: row.membershipId,
        fromClanNames: (row.from || []).map((id) => nameOf.get(id)), reason: message,
      });
    }
  }
  await createAuditLog({
    userId: actorId, action: 'CLANS_MERGED', entityType: 'Clan', entityId: toClanId,
    newValues: {
      toClanId, fromClanIds: p.fromClans.map((c) => c.id),
      mentees: report.mentees.length, failed: report.failed.length,
      mentorsAdded: report.mentorsAdded.map((m) => m.userId),
    },
  }).catch(() => {});
  return report;
}

module.exports = { plan, merge, targetProblem };
