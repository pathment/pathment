'use strict';

/**
 * A round has mentors, and one way to move everybody's clock.
 *
 * A selection round is a clan, so the people who review it are its mentors —
 * but nothing on the round's own screen said who they were or let you add
 * one, which read as "a round cannot have mentors". It can; the roster was
 * simply somewhere else.
 *
 * And deadlines: each candidate's work is due a number of days after THEY
 * joined, so an arrival on the last day gets the same window as the first.
 * What was missing was a way to give the whole round more time at once,
 * without opening twenty candidates one by one.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const selection = require('../../src/services/poolClanSelectionService');

const PoolTask = () => models.AssignedTask.scope('withPoolWork');
let ctx;

async function round() {
  // Through the real door: createRound goes via clanService, which is what
  // gives the lead mentor their membership.
  const clan = await poolClanService.createRound({
    programId: ctx.program.id, name: 'Spring round', leadMentorId: ctx.mentor.id,
  }, ctx.admin);
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: 'L1' });
  const step = await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'Foundations' });
  await step.update({ dueOffsetDays: 7 });
  await poolClanService.setLevelRules(clan.id, [{ level: 'beginner', roadmapId: roadmap.id }], ctx.admin);
  return clan;
}

const candidate = async (clan, email) => {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(clan.id, { userId: user.id, role: 'mentee', level: 'beginner' }, ctx.admin);
  return user;
};

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('the team', () => {
  it('names the round\'s mentors on the round itself', async () => {
    const clan = await round();
    const co = await seed.createMentor({ email: 'co@test.com' });
    await clanService.addMember(clan.id, { userId: co.id, role: 'co_mentor' }, ctx.admin);

    const { round: shown } = await selection.detail(clan.id);

    expect(shown.mentors.map((m) => m.role).sort()).toEqual(['co_mentor', 'lead_mentor']);
    const them = shown.mentors.find((m) => m.role === 'co_mentor');
    expect(them).toMatchObject({ id: co.id, email: 'co@test.com' });
  });

  it('leaves candidates out of the team', async () => {
    const clan = await round();
    await candidate(clan, 'ada@test.com');

    const { round: shown } = await selection.detail(clan.id);

    expect(shown.mentors.map((m) => m.id)).toEqual([ctx.mentor.id]);
  });

  it('a mentor added to a round keeps it among their clans', async () => {
    const clan = await round();
    const co = await seed.createMentor({ email: 'co@test.com' });
    await clanService.addMember(clan.id, { userId: co.id, role: 'co_mentor' }, ctx.admin);

    const mine = await clanService.getMembershipsForUser(co.id);

    expect(mine.map((m) => m.clanId)).toContain(clan.id);
  });
});

describe('more time for everybody', () => {
  it('moves every unfinished deadline in the round by the days given', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com');
    const bo = await candidate(clan, 'bo@test.com');
    const before = await PoolTask().findAll({ where: { clanId: clan.id }, attributes: ['id', 'menteeId', 'dueDate'] });
    expect(before).toHaveLength(2);

    const out = await poolClanService.extendEveryone(clan.id, { days: 5 }, ctx.admin);

    expect(out.moved).toBe(2);
    for (const task of await PoolTask().findAll({ where: { clanId: clan.id } })) {
      const was = before.find((t) => t.id === task.id);
      expect(new Date(task.dueDate) - new Date(was.dueDate)).toBe(5 * 24 * 60 * 60 * 1000);
    }
    expect([ada.id, bo.id].sort()).toEqual(before.map((t) => t.menteeId).sort());
  });

  it('leaves finished work where it is', async () => {
    const clan = await round();
    await candidate(clan, 'ada@test.com');
    const task = await PoolTask().findOne({ where: { clanId: clan.id } });
    await task.update({ status: 'completed' });

    const out = await poolClanService.extendEveryone(clan.id, { days: 5 }, ctx.admin);

    expect(out.moved).toBe(0);
  });

  it('can move one level only', async () => {
    const clan = await round();
    await candidate(clan, 'ada@test.com');
    const other = await seed.createUser({ role: 'mentee', email: 'bo@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: other.id } });
    await clanService.addMember(clan.id, { userId: other.id, role: 'mentee', level: 'senior' }, ctx.admin);

    const out = await poolClanService.extendEveryone(clan.id, { days: 3, level: 'beginner' }, ctx.admin);

    expect(out.moved).toBe(1);
  });

  it('refuses a number of days that is not one', async () => {
    const clan = await round();
    await expect(poolClanService.extendEveryone(clan.id, { days: 0 }, ctx.admin)).rejects.toThrow(/days/i);
    await expect(poolClanService.extendEveryone(clan.id, { days: 400 }, ctx.admin)).rejects.toThrow(/days/i);
  });

  it('refuses on a clan that is not a round', async () => {
    const ordinary = await models.Clan.create({
      programId: ctx.program.id, name: 'Ordinary', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
    });
    await expect(poolClanService.extendEveryone(ordinary.id, { days: 3 }, ctx.admin)).rejects.toThrow(/selection round/i);
  });
});
