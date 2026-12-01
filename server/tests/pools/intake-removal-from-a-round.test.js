'use strict';

/**
 * Removing an applicant who is in a selection ROUND (a clan of kind 'pool').
 * The old path looked the round up as a `CandidatePool` and failed every such
 * removal with "Pool not found".
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const removal = require('../../src/services/applicationRemovalService');

it('withdraws them from the round, ends their place in it and keeps the record', async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  const cohort = await models.Cohort.create({ programId: program.id, name: 'Spring intake', status: 'open' });
  const round = await poolClanService.createRound({ programId: program.id, name: 'Spring round', leadMentorId: mentor.id }, admin);

  const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
  await clanService.addMember(round.id, { userId: user.id, role: 'mentee', level: 'beginner' }, admin);
  const app = await models.Application.create({
    cohortId: cohort.id, userId: user.id, email: 'ada@test.com', firstName: 'Ada', lastName: 'L', status: 'accepted', source: 'public_link', responses: {},
  });
  await poolClanService.linkApplication(round.id, user.id, app.id);

  const preview = await removal.preview(app.id);
  expect(preview.pools).toHaveLength(1);
  expect(preview.pools[0].poolName).toBe('Spring round');

  const out = await removal.remove(app.id, { reason: 'Left the programme' }, admin);
  expect(out.application.status).toBe('removed');

  const member = await models.PoolMember.findOne({ where: { clanId: round.id, userId: user.id } });
  expect(member.decision).toBe('withdrawn');
  const seat = await models.ClanMembership.findOne({ where: { clanId: round.id, userId: user.id, role: 'mentee' } });
  expect(seat.status).toBe('removed');
});
