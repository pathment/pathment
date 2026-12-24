'use strict';

/**
 * A round's people can go to any programme's clans, not only the round's own.
 *
 * Pinned here:
 *   - the picker lists the programmes the caller may place into, and one
 *     programme's clans, cohort and standing, never another selection round;
 *   - placing across programmes enrolls the person in the CLAN's programme and
 *     leaves the round's alone; a standing clan enrolls nobody;
 *   - another programme needs `pool.select` there, when the clan is saved, when
 *     it is chosen, and when somebody is placed — and a refused move must not
 *     leave the candidate selected (they would have been told so).
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const selection = require('../../src/services/poolClanSelectionService');
const placement = require('../../src/services/poolPlacementService');

let ctx;

async function candidate(email) {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(ctx.round.id, { userId: user.id, role: 'mentee', level: null });
  const member = await models.PoolMember.findOne({ where: { clanId: ctx.round.id, userId: user.id } });
  return { user, member };
}

beforeEach(async () => {
  await seed.cleanDb();
  jest.clearAllMocks();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const own = await seed.createProgram({ createdBy: admin.id, name: 'Comsats' });
  const other = await seed.createProgram({ createdBy: admin.id, name: 'Qantara' });
  const round = await models.Clan.create({ programId: own.id, name: 'Pool', kind: 'pool', createdBy: admin.id });
  const cohortClan = await seed.createClan({ programId: other.id, leadMentor: mentor, name: 'Qantara 1' });
  const standing = await seed.createClan({ programId: other.id, leadMentor: mentor, name: 'Qantara Alumni' });
  await standing.update({ kind: 'standing' });
  const otherRound = await models.Clan.create({ programId: other.id, name: 'Other pool', kind: 'pool', createdBy: admin.id });
  // Selects for the round's programme and nothing else.
  const scoped = await seed.createUser({ role: 'mentor', email: 'scoped@test.com' });
  await models.RoleAssignment.create({ userId: scoped.id, role: 'program_admin', scopeType: 'program', scopeId: own.id });
  ctx = { admin, mentor, own, other, round, cohortClan, standing, otherRound, scoped };
});

describe('choosing where people go', () => {
  it('opens on the round\'s own programme, with the others beside it', async () => {
    const out = await placement.destinations(ctx.round.id, {}, ctx.admin);
    expect(out.programId).toBe(ctx.own.id);
    expect(out.clans).toEqual([]);
    expect(out.programs.map((p) => [p.name, p.clanCount])).toEqual([['Comsats', 0], ['Qantara', 2]]);
  });

  it('shows another programme\'s cohort and standing clans, with lead and mentees, and no rounds', async () => {
    const mentee = await seed.createMentee();
    await clanService.addMember(ctx.cohortClan.id, { userId: mentee.id, role: 'mentee' });
    const { clans } = await placement.destinations(ctx.round.id, { programId: ctx.other.id }, ctx.admin);
    expect(clans.map((c) => [c.name, c.kind, c.active])).toEqual([['Qantara 1', 'cohort', 1], ['Qantara Alumni', 'standing', 0]]);
    expect(clans.every((c) => c.lead?.id === ctx.mentor.id && !c.problem)).toBe(true);
  });

  it('offers a programme admin only their own programme', async () => {
    const out = await placement.destinations(ctx.round.id, {}, ctx.scoped);
    expect(out.programs.map((p) => p.name)).toEqual(['Comsats']);
    await expect(placement.destinations(ctx.round.id, { programId: ctx.other.id }, ctx.scoped)).rejects.toThrow(/cannot place/);
    await expect(placement.preview(ctx.round.id, { programId: ctx.other.id }, ctx.scoped)).rejects.toThrow(/cannot place/);
  });
});

describe('the round\'s chosen clans', () => {
  const save = (ids, actor) => poolClanService.setSelectionSettings(ctx.round.id, { targetClanIds: ids }, actor);

  it('may be in another programme, and come back named', async () => {
    await save([ctx.cohortClan.id], ctx.admin);
    const out = await placement.destinations(ctx.round.id, {}, ctx.admin);
    expect(out.chosen.map((c) => [c.name, c.programName])).toEqual([['Qantara 1', 'Qantara']]);
  });

  it('refuses a selection round, and a programme the actor does not select for', async () => {
    await expect(save([ctx.otherRound.id], ctx.admin)).rejects.toThrow(/selection round/);
    await expect(save([ctx.cohortClan.id], ctx.scoped)).rejects.toThrow(/cannot place/);
  });

  it('keeps a clan somebody else chose when a programme admin saves', async () => {
    await save([ctx.cohortClan.id], ctx.admin);
    await expect(save([ctx.cohortClan.id], ctx.scoped)).resolves.toBeTruthy();
  });
});

describe('suggestions', () => {
  it('come from the programme being looked at, cohort clans before standing ones', async () => {
    const { member } = await candidate('ada@test.com');
    const own = await placement.preview(ctx.round.id, { memberIds: [member.id] }, ctx.admin);
    expect(own.rows[0].proposedClanId).toBeNull();

    const there = await placement.preview(ctx.round.id, { memberIds: [member.id], programId: ctx.other.id }, ctx.admin);
    expect(there.clans).toHaveLength(2);
    expect(there.rows[0].proposedClanId).toBe(ctx.cohortClan.id);
  });

  it('keep the standing clan somebody was already planned for', async () => {
    const { member } = await candidate('ada@test.com');
    await selection.decide(ctx.round.id, { memberIds: [member.id], decision: 'selected' }, ctx.admin);
    await placement.setTargets(ctx.round.id, [{ memberId: member.id, clanId: ctx.standing.id }], ctx.admin);
    const out = await placement.preview(ctx.round.id, {}, ctx.admin);
    expect(out.rows[0].proposedClanId).toBe(ctx.standing.id);
  });
});

describe('moving across programmes', () => {
  it('enrolls them in the clan\'s programme, not the round\'s', async () => {
    const { user, member } = await candidate('ada@test.com');
    const out = await selection.moveToClan(ctx.round.id, { memberIds: [member.id], clanId: ctx.cohortClan.id }, ctx.admin);
    expect(out.summary.placed).toBe(1);

    const enrollments = await models.Enrollment.findAll({ where: { menteeId: user.id } });
    expect(enrollments.map((e) => [e.programId, e.status])).toEqual([[ctx.other.id, 'active']]);
    await member.reload();
    expect(member.placedClanId).toBe(ctx.cohortClan.id);
    expect(member.placedEnrollmentId).toBe(enrollments[0].id);
  });

  it('puts them in a standing clan with a mentee profile and no enrollment', async () => {
    const { user, member } = await candidate('ada@test.com');
    const out = await selection.moveToClan(ctx.round.id, { memberIds: [member.id], clanId: ctx.standing.id }, ctx.admin);
    expect(out.summary.placed).toBe(1);

    expect(await models.Enrollment.count({ where: { menteeId: user.id } })).toBe(0);
    expect(await models.MenteeProfile.count({ where: { userId: user.id } })).toBe(1);
    expect(await models.ClanMembership.count({ where: { userId: user.id, clanId: ctx.standing.id, status: 'active' } })).toBe(1);
    await member.reload();
    expect(member.placedAt).toBeTruthy();
    expect(member.placedEnrollmentId).toBeNull();
  });

  it('refuses somebody without that programme, and selects nobody on the way', async () => {
    const { member } = await candidate('ada@test.com');
    await expect(selection.moveToClan(ctx.round.id, { memberIds: [member.id], clanId: ctx.cohortClan.id }, ctx.scoped)).rejects.toThrow(/cannot place/);
    expect((await member.reload()).decision).toBeNull();
  });

  it('checks again when a plan somebody else made is run', async () => {
    const { member } = await candidate('ada@test.com');
    await selection.decide(ctx.round.id, { memberIds: [member.id], decision: 'selected' }, ctx.admin);
    await placement.setTargets(ctx.round.id, [{ memberId: member.id, clanId: ctx.cohortClan.id }], ctx.admin);
    const out = await placement.place(ctx.round.id, {}, ctx.scoped);
    expect(out.results[0]).toMatchObject({ result: 'failed', code: 'wrong_program' });
  });
});
