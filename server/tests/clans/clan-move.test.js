'use strict';

/**
 * Move clans from the handover pool: who may, and that a move started from the
 * screen does exactly what the script does — runs in the background, reports
 * progress, and lands the mentees with their work.
 *
 * `clan.merge` is held by a super admin and granted to anybody else, at a
 * programme, through the Clan mover role. A clan mover for one programme can
 * neither see nor move another programme's clans.
 */

const { models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const clanMoves = require('../../src/services/clanMoveService');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const { cleanDb, createAdmin, createMentor, createMentee, createProgram } = require('../helpers/seed');

let admin, mover, outsider, leadA, leadB, mentees, program, other, clanA, clanB, cohortTarget, foreignClan, step;

beforeEach(async () => {
  await cleanDb();
  admin = await createAdmin({ email: 'move-admin@test.com' });
  mover = await createMentor({ email: 'mover@test.com' });
  outsider = await createMentor({ email: 'outsider@test.com' });
  leadA = await createMentor({ email: 'lead-a@test.com', firstName: 'Tahira' });
  leadB = await createMentor({ email: 'lead-b@test.com', firstName: 'Tania' });
  mentees = [];
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    mentees.push(await createMentee({ email: `mover-mentee-${i}@test.com`, firstName: `M${i}` }));
  }

  program = await createProgram({ createdBy: admin.id, name: 'Full Stack' });
  other = await createProgram({ createdBy: admin.id, name: 'Qantara' });
  clanA = await models.Clan.create({ programId: program.id, name: 'Quirky · Standing', kind: 'standing', leadMentorId: leadA.id, createdBy: admin.id });
  clanB = await models.Clan.create({ programId: program.id, name: "Female's clan", kind: 'standing', leadMentorId: leadB.id, createdBy: admin.id });
  cohortTarget = await models.Clan.create({ programId: program.id, name: 'Live Cohort', kind: 'cohort', leadMentorId: leadB.id, createdBy: admin.id });
  foreignClan = await models.Clan.create({ programId: other.id, name: 'Elsewhere', kind: 'standing', leadMentorId: leadA.id, createdBy: admin.id });
  await clanService.addMember(clanA.id, { userId: leadA.id, role: 'lead_mentor' });
  await clanService.addMember(clanB.id, { userId: leadB.id, role: 'lead_mentor' });
  await clanService.addMember(cohortTarget.id, { userId: leadB.id, role: 'lead_mentor' });
  for (const m of mentees) {
    // eslint-disable-next-line no-await-in-loop
    await clanService.addMember(clanA.id, { userId: m.id, role: 'mentee' });
  }

  const roadmap = await models.Roadmap.create({ programId: program.id, name: 'R', createdBy: leadA.id });
  step = await models.RoadmapTask.create({ roadmapId: roadmap.id, title: 'Build', type: 'assignment', taskOrder: 1, description: 'd', difficulty: 'easy', deliverable: 'x' });
  await models.AssignedTask.create({
    menteeId: mentees[0].id, mentorId: leadA.id, clanId: clanA.id, roadmapTaskId: step.id,
    status: 'in_progress', assignedAt: new Date('2026-11-01'),
  }, { validate: false });

  await models.RoleAssignment.create({ userId: mover.id, role: 'clan_mover', scopeType: 'program', scopeId: program.id });
});

const as = (user, fn) => runWithRequestContext({ organizationId: clanA.organizationId, userId: user.id, portalRole: 'admin' }, fn);

/** Wait for the background run the screen would poll. */
async function settle(user, id) {
  for (let i = 0; i < 100; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const move = await as(user, () => clanMoves.get(user, id));
    if (move.status !== 'running') return move;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('move did not finish');
}

describe('who may move clans', () => {
  it('refuses somebody without clan.merge', async () => {
    await expect(as(outsider, () => clanMoves.options(outsider))).rejects.toThrow(/permission to move clans/);
  });

  it('a clan mover sees only their programme', async () => {
    const opts = await as(mover, () => clanMoves.options(mover));
    expect(opts.unrestricted).toBe(false);
    expect(opts.clans.map((c) => c.id)).not.toContain(foreignClan.id);
    expect(opts.clans.map((c) => c.id)).toEqual(expect.arrayContaining([clanA.id, clanB.id]));
  });

  it('a clan mover cannot move another programme\'s clan', async () => {
    await expect(as(mover, () => clanMoves.preview(mover, { fromClanIds: [foreignClan.id] })))
      .rejects.toThrow(/cannot move clans/);
  });

  it('a super admin sees every programme', async () => {
    const opts = await as(admin, () => clanMoves.options(admin));
    expect(opts.unrestricted).toBe(true);
    expect(opts.clans.map((c) => c.id)).toContain(foreignClan.id);
  });
});

describe('previewing a move', () => {
  it('lists who moves and suggests a clan, with no mentors to bring', async () => {
    const p = await as(mover, () => clanMoves.preview(mover, { fromClanIds: [clanA.id] }));
    expect(p.mentees.map((m) => m.id).sort()).toEqual(mentees.map((m) => m.id).sort());
    expect(p.mentees.find((m) => m.id === mentees[0].id).open).toBe(1);
    expect(p.mentors).toBeUndefined();
    expect(p.targets.map((t) => t.id)).not.toContain(clanA.id);
    expect([clanB.id, cohortTarget.id]).toContain(p.suggestedClanId);
  });

  it('refuses clans from two programmes', async () => {
    await expect(as(admin, () => clanMoves.preview(admin, { fromClanIds: [clanA.id, foreignClan.id] })))
      .rejects.toThrow(/one programme/);
  });
});

describe('running a move', () => {
  it('moves everyone with their work, in the background', async () => {
    const started = await as(mover, () => clanMoves.start(mover, { fromClanIds: [clanA.id], toClanId: clanB.id }));
    expect(started.status).toBe('running');
    const done = await settle(mover, started.id);
    expect(done.status).toBe('done');
    expect(done.totals).toMatchObject({ moved: 3, failed: 0, tasks: 1, retired: 1 });
    expect(done.totals.mentorsAdded).toBeUndefined();
    expect(await models.ClanMembership.count({ where: { clanId: clanB.id, userId: leadA.id } })).toBe(0);

    const seated = await models.ClanMembership.count({ where: { clanId: clanB.id, role: 'mentee', status: 'active' } });
    expect(seated).toBe(3);
    const left = await models.ClanMembership.count({ where: { clanId: clanA.id, role: 'mentee', status: 'active' } });
    expect(left).toBe(0);
  });

  it('moves only the mentees chosen', async () => {
    const started = await as(admin, () => clanMoves.start(admin, {
      fromClanIds: [clanA.id], toClanId: clanB.id, menteeIds: [mentees[1].id],
    }));
    const done = await settle(admin, started.id);
    expect(done.totals.moved).toBe(1);
    const stayed = await models.ClanMembership.count({ where: { clanId: clanA.id, role: 'mentee', status: 'active' } });
    expect(stayed).toBe(2);
  });

  it('into a live cohort clan, the work hangs off their enrolment', async () => {
    const started = await as(admin, () => clanMoves.start(admin, { fromClanIds: [clanA.id], toClanId: cohortTarget.id }));
    await settle(admin, started.id);
    const copy = await models.AssignedTask.findOne({ where: { clanId: cohortTarget.id, menteeId: mentees[0].id } });
    expect(copy).toBeTruthy();
    expect(copy.enrollmentId).toBeTruthy();
    const seat = await models.ClanMembership.findOne({ where: { clanId: cohortTarget.id, userId: mentees[0].id, role: 'mentee' } });
    expect(seat.enrollmentId).toBe(copy.enrollmentId);
  });

  it('can create the clan to move into', async () => {
    // The plan gate on standing clans is its own concern (and its own tests);
    // a fixture database has no plans seeded.
    jest.spyOn(require('../../src/services/standingClanService'), 'assertStandingClanPlan').mockResolvedValue(true);
    jest.spyOn(require('../../src/services/organizationService'), 'assertLimit').mockResolvedValue(true);
    const started = await as(admin, () => clanMoves.start(admin, {
      fromClanIds: [clanA.id], newClan: { name: 'Girls · Full Stack', leadMentorId: leadB.id },
    }));
    const done = await settle(admin, started.id);
    expect(done.toClan.name).toBe('Girls · Full Stack');
    const made = await models.Clan.findByPk(done.toClan.id);
    expect(made.kind).toBe('standing');
    expect(made.programId).toBe(program.id);
    expect(done.totals.moved).toBe(3);
  });

  it('a clan mover cannot move into another programme\'s clan', async () => {
    await expect(as(mover, () => clanMoves.start(mover, { fromClanIds: [clanA.id], toClanId: foreignClan.id })))
      .rejects.toThrow(/cannot move clans/);
  });

  it('lists past moves', async () => {
    const started = await as(admin, () => clanMoves.start(admin, { fromClanIds: [clanA.id], toClanId: clanB.id }));
    await settle(admin, started.id);
    const moves = await as(admin, () => clanMoves.list(admin));
    expect(moves[0]).toMatchObject({ id: started.id, status: 'done', toClan: { id: clanB.id } });
  });
});
