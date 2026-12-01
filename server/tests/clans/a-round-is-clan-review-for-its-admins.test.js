'use strict';

/**
 * An admin opens a round's Candidates tab and sees clan review, without
 * joining the round.
 *
 * The tab IS the mentor's clan review, asking as a mentor of the round
 * (X-Portal-Role: mentor, X-Active-Clan: the round). Clan review is built on
 * the clans you mentor, so an admin who was not on the round's mentor team saw
 * nobody. Anybody who may `pool.review` the round now counts as its mentor for
 * that request — and for nothing wider.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const cohortService = require('../../src/services/cohortService');
const authzService = require('../../src/services/authzService');
const { runWithRequestContext } = require('../../src/utils/auditContext');

let ctx;

const asMentorOf = (userId, clanId, fn) =>
  runWithRequestContext({ userId, portalRole: 'mentor', portalClanId: clanId }, fn);

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const round = await poolClanService.createRound({ programId: program.id, name: 'Spring round' }, admin);
  const candidate = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
  await models.MenteeProfile.destroy({ where: { userId: candidate.id } });
  await clanService.addMember(round.id, { userId: candidate.id, role: 'mentee' }, admin);
  ctx = { admin, program, round, candidate };
});

it('counts an admin as the round\'s mentor while they review it', async () => {
  const { admin, round, candidate } = ctx;

  const clans = await asMentorOf(admin.id, round.id, () => authzService.mentoredClanIds(admin.id));
  expect(clans).toContain(round.id);

  const { cohort } = await asMentorOf(admin.id, round.id, () => cohortService.getCohort(admin.id, { clanId: round.id }));
  expect(cohort.map((m) => m.id)).toContain(candidate.id);

  // Nobody was put on the round to make that happen.
  const team = await models.ClanMembership.count({ where: { clanId: round.id, userId: admin.id } });
  expect(team).toBe(0);
});

it('grants nothing outside that request', async () => {
  const { admin, round } = ctx;
  expect(await authzService.mentoredClanIds(admin.id)).not.toContain(round.id);
  const asAdmin = await runWithRequestContext(
    { userId: admin.id, portalRole: 'admin', portalClanId: round.id },
    () => authzService.mentoredClanIds(admin.id),
  );
  expect(asAdmin).not.toContain(round.id);
});

it('never adds the round when somebody else\'s clans are being resolved', async () => {
  const { admin, round } = ctx;
  const mentor = await seed.createMentor();
  const theirs = await asMentorOf(admin.id, round.id, () => authzService.mentoredClanIds(mentor.id));
  expect(theirs).not.toContain(round.id);
});

it('does not open an ordinary clan, or a round, to somebody who cannot review it', async () => {
  const { admin, program, round, candidate } = ctx;
  const ordinary = await seed.createClan({ programId: program.id, name: 'Ordinary clan', createdBy: admin.id });
  const mine = await asMentorOf(admin.id, ordinary.id, () => authzService.mentoredClanIds(admin.id));
  expect(mine).not.toContain(ordinary.id);

  const theirs = await asMentorOf(candidate.id, round.id, () => authzService.mentoredClanIds(candidate.id));
  expect(theirs).not.toContain(round.id);
});
