'use strict';

/**
 * The Selection tab, end to end: criteria in the round's settings, tick
 * candidates and decide, then move them into a real clan of the programme.
 * No shortlist has to be generated and confirmed first.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const selection = require('../../src/services/poolClanSelectionService');

let ctx;

const candidate = async (clan, email) => {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(clan.id, { userId: user.id, role: 'mentee', level: 'beginner' }, ctx.admin);
  return { user, member: await models.PoolMember.findOne({ where: { clanId: clan.id, userId: user.id } }) };
};

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const round = await poolClanService.createRound({ programId: program.id, name: 'Spring round', leadMentorId: mentor.id }, admin);
  ctx = { admin, mentor, program, round };
});

it('keeps the selection criteria with the round', async () => {
  await poolClanService.setSelectionSettings(ctx.round.id, { criteria: { minScorePct: 60, minDonePct: 80 } }, ctx.admin);
  const settings = poolClanService.selectionSettings(await models.Clan.findByPk(ctx.round.id));
  expect(settings.criteria).toEqual({ minScorePct: 60, minDonePct: 80 });

  await expect(poolClanService.setSelectionSettings(ctx.round.id, { criteria: { minScorePct: 140 } }, ctx.admin))
    .rejects.toThrow(/percentage/);
});

it('decides for several candidates at once, without a shortlist', async () => {
  const a = await candidate(ctx.round, 'a@test.com');
  const b = await candidate(ctx.round, 'b@test.com');

  const out = await selection.decide(ctx.round.id, { memberIds: [a.member.id, b.member.id], decision: 'selected' }, ctx.admin);
  expect(out.changed).toBe(2);
  expect((await a.member.reload()).decision).toBe('selected');

  await selection.decide(ctx.round.id, { memberIds: [b.member.id], decision: null }, ctx.admin);
  expect((await b.member.reload()).decision).toBeNull();
});

it('moves candidates into a clan, selecting them on the way', async () => {
  const lead = await seed.createMentor({ email: 'lead@test.com' });
  const target = await seed.createClan({ programId: ctx.program.id, createdBy: ctx.admin.id, leadMentor: lead, name: 'Cohort A' });
  const a = await candidate(ctx.round, 'a@test.com');

  const out = await selection.moveToClan(ctx.round.id, { memberIds: [a.member.id], clanId: target.id }, ctx.admin);

  expect(out.summary.placed).toBe(1);
  const member = await a.member.reload();
  expect(member.decision).toBe('selected');
  expect(member.placedAt).not.toBeNull();
  const seat = await models.ClanMembership.findOne({ where: { clanId: target.id, userId: a.user.id, role: 'mentee' } });
  expect(seat).not.toBeNull();
});

it('forgets a candidate removed from the round, and takes them back with their record', async () => {
  const a = await candidate(ctx.round, 'a@test.com');
  await selection.decide(ctx.round.id, { memberIds: [a.member.id], decision: 'waitlisted' }, ctx.admin);

  await clanService.removeMember(ctx.round.id, a.user.id, 'mentee');
  expect((await selection.roster(ctx.round.id)).candidates).toHaveLength(0);
  const out = await selection.decide(ctx.round.id, { memberIds: [a.member.id], decision: 'selected' }, ctx.admin);
  expect(out.changed).toBe(0);

  await clanService.addMember(ctx.round.id, { userId: a.user.id, role: 'mentee', level: 'beginner' }, ctx.admin);
  const [back] = (await selection.roster(ctx.round.id)).candidates;
  expect(back.userId).toBe(a.user.id);
  expect(back.decision).toBe('waitlisted');
});
