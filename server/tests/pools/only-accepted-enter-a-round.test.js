'use strict';

/**
 * Nobody enters a selection round until somebody has said yes.
 *
 * An applicant used to be pulled into the round their intake feeds the moment
 * the automatic review settled their level — four seconds after they applied,
 * while their application still read "under review". They were invited by
 * email, given a level's work and emailed about that too, all before a human
 * had looked at them. Acceptance is the decision; a level is only how the work
 * is chosen once that decision is made.
 *
 * Both shapes of round are gated the same way, because the old pools are still
 * live and reachable, and this is the path the live bug came in on.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const groqService = require('../../src/services/groqService');
const levelRules = require('../../src/services/levelRecommendationService');
const poolClanService = require('../../src/services/poolClanService');
const poolService = require('../../src/services/poolService');
const automation = require('../../src/services/poolAutomationService');
const applicationService = require('../../src/services/applicationService');

const LEVELS = [{ key: 'beginner', label: 'Beginner' }, { key: 'senior', label: 'Senior' }];
const RULES = {
  baseLevelKey: 'beginner',
  levels: [{
    levelKey: 'senior', minMet: 1,
    criteria: [{ key: 'ships_code', label: 'Has shipped real projects', how: 'Real repositories' }],
  }],
};

let ctx;

async function intakeWithRound() {
  const clan = await models.Clan.create({
    programId: ctx.program.id, name: 'Spring round', kind: 'pool',
    createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
  });
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: 'L1' });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'Foundations' });
  await poolClanService.setLevelRules(clan.id, [{ level: 'beginner', roadmapId: roadmap.id }], ctx.admin);

  const cohort = await models.Cohort.create({
    programId: ctx.program.id, name: 'Spring intake', status: 'open',
    levels: LEVELS, intakeFormSchema: [], poolClanId: clan.id,
  });
  await levelRules.setRules(cohort.id, RULES);
  await levelRules.setAutomation(cohort.id, { readGithub: false });
  return { clan, cohort };
}

const applicant = (cohort, status = 'pending') => models.Application.create({
  cohortId: cohort.id, email: 'ada@test.com', firstName: 'Ada', lastName: 'L',
  level: 'beginner', selfSelectedLevel: 'beginner', levelSource: 'self',
  status, source: 'public_link', responses: {},
});

beforeEach(async () => {
  await seed.cleanDb();
  jest.clearAllMocks();
  // Agrees with what the applicant picked, so the level confirms itself and
  // the ONLY thing left standing between them and the round is acceptance.
  groqService.generateText = jest.fn(async () => JSON.stringify({
    criteria: [{ key: 'ships_code', verdict: 'false', quote: '', note: '' }], coherence: '',
  }));
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});
afterEach(() => { delete groqService.generateText; });

describe('a round that is a clan', () => {
  it('does not take an applicant who is still under review, confirmed level or not', async () => {
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'under_review');
    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });

    await automation.autoLevel(application.id);          // agrees → level confirms itself
    expect((await application.reload()).levelConfirmedAt).toBeTruthy();

    const out = await automation.placeIntoPoolClan(application.id);

    expect(out).toEqual({ placed: false, reason: 'not_accepted' });
    expect(await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: user.id } })).toBeNull();
    expect(await models.PoolMember.findOne({ where: { clanId: clan.id } })).toBeNull();
    // And no work, which is what reached them by email.
    expect(await models.AssignedTask.scope('withPoolWork').count({ where: { menteeId: user.id } })).toBe(0);
  });

  it('takes them once they are accepted', async () => {
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'under_review');
    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });

    await automation.autoLevel(application.id);
    await application.update({ status: 'accepted' });
    await automation.placeIntoPoolClan(application.id);

    const membership = await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(membership).toBeTruthy();
    expect(membership.level).toBe('beginner');
  });

  it('takes an accepted applicant whose level nobody confirmed, at that level', async () => {
    // Acceptance is the gate. Refusing these was how accepted applicants were
    // left outside the round with nothing to bring them back.
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'accepted');
    await application.update({ level: 'senior', levelConfirmedAt: null });
    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });

    const out = await automation.placeIntoPoolClan(application.id);

    expect(out.placed).toBe(true);
    const membership = await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(membership.level).toBe('senior');
  });
});

describe('a round that is an old pool', () => {
  const poolWithIntake = async (cohortId) => {
    const pool = await poolService.createPool({
      programId: ctx.program.id, name: 'Tester selection', createdById: ctx.admin.id,
      selectionQuota: 5,
    }, ctx.admin);
    await poolService.updatePool(pool.id, { settings: { autoAddFromCohortIds: [cohortId] } }, ctx.admin);
    return poolService.getPool(pool.id);
  };

  it('does not auto-add an applicant who is under review', async () => {
    const { cohort } = await intakeWithRound();
    const pool = await poolWithIntake(cohort.id);
    const application = await applicant(cohort, 'under_review');

    await automation.onApplication(application);

    expect(await models.PoolMember.findAll({ where: { poolId: pool.id } })).toHaveLength(0);
  });

  it('auto-adds them once accepted', async () => {
    const { cohort } = await intakeWithRound();
    const pool = await poolWithIntake(cohort.id);
    const application = await applicant(cohort, 'accepted');

    await automation.onApplication(application);

    const members = await models.PoolMember.findAll({ where: { poolId: pool.id } });
    expect(members).toHaveLength(1);
    expect(members[0].email).toBe('ada@test.com');
  });

  it('backfills only the accepted ones when an intake is attached', async () => {
    const { cohort } = await intakeWithRound();
    const pool = await poolWithIntake(cohort.id);
    await applicant(cohort, 'accepted');
    await models.Application.create({
      cohortId: cohort.id, email: 'under@test.com', firstName: 'Un', lastName: 'Der',
      level: 'beginner', status: 'under_review', source: 'public_link', responses: {},
    });

    await automation.backfillCohort(pool, cohort.id);

    const emails = (await models.PoolMember.findAll({ where: { poolId: pool.id } })).map((m) => m.email);
    expect(emails).toEqual(['ada@test.com']);
  });
});

describe('accepting is what moves them', () => {
  it('puts an accepted applicant into the round without anybody else pressing anything', async () => {
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'under_review');
    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });
    await automation.autoLevel(application.id);        // settles the level, places nobody

    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);

    const membership = await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(membership).toBeTruthy();
    expect(membership.level).toBe('beginner');
  });

  it('places someone accepted before they had an account, once they have one', async () => {
    // Acceptance emails them an invitation, so the usual order is accept
    // first, account second. The round has to catch up when the account lands.
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'under_review');
    await automation.autoLevel(application.id);
    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);
    expect(await models.ClanMembership.findOne({ where: { clanId: clan.id } })).toBeNull();

    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });
    await automation.placeAcceptedForUser(user.id);

    const membership = await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(membership).toBeTruthy();
  });

  it('places nobody for an account whose application is still under review', async () => {
    const { clan, cohort } = await intakeWithRound();
    const application = await applicant(cohort, 'under_review');
    await automation.autoLevel(application.id);
    const user = await seed.createUser({ role: 'mentee', email: 'ada@test.com' });
    await models.MenteeProfile.destroy({ where: { userId: user.id } });

    await automation.placeAcceptedForUser(user.id);

    expect(await models.ClanMembership.findOne({ where: { clanId: clan.id } })).toBeNull();
  });
});
