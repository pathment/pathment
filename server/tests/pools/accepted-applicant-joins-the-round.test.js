'use strict';

/**
 * Accept an applicant and they are in the round their intake feeds, with the
 * work for their level. No second click, whatever order things happen in.
 *
 * What used to go wrong, each case below a way an accepted applicant was lost:
 *   - accepted, but their level was "unconfirmed" (the review disagreed with
 *     their own pick), so placement refused them and nothing ever retried;
 *   - the invitation carried the round as its clan, so registering made a bare
 *     membership: no level, no selection record, no work, and every later
 *     placement saw "already a member" and stopped;
 *   - a level changed after they joined crashed on the round's records (they
 *     have no old-style pool), so their work never moved with it;
 *   - attaching a round to an intake took nobody already accepted;
 *   - an existing account placed on accept then hit "already a mentee" when
 *     it opened the very invitation that told it so.
 *
 * And the other shape: an intake with NO round. Accepting it is an invitation
 * and nothing more; the admin places them in a clan from the intake.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const poolClanService = require('../../src/services/poolClanService');
const automation = require('../../src/services/poolAutomationService');
const applicationService = require('../../src/services/applicationService');
const authService = require('../../src/services/authService');
const clanService = require('../../src/services/clanService');

const LEVELS = [{ key: 'beginner', label: 'Beginner' }, { key: 'senior', label: 'Senior' }];
const PoolTask = () => models.AssignedTask.scope('withPoolWork');
let ctx;

async function roadmapWithStep(name, title) {
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title });
  return roadmap;
}

async function round(name = 'Spring round') {
  const clan = await models.Clan.create({
    programId: ctx.program.id, name, kind: 'pool', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
  });
  const beginner = await roadmapWithStep(`${name} L1`, 'Foundations');
  const senior = await roadmapWithStep(`${name} L2`, 'Knowledge agent');
  await poolClanService.setLevelRules(clan.id, [
    { level: 'beginner', roadmapId: beginner.id },
    { level: 'senior', roadmapId: senior.id },
  ], ctx.admin);
  return clan;
}

const intake = (poolClanId = null) => models.Cohort.create({
  programId: ctx.program.id, name: 'Spring intake', status: 'open',
  levels: LEVELS, intakeFormSchema: [], poolClanId,
});

const applicant = (cohort, { email = 'ada@test.com', level = 'beginner', status = 'under_review', confirmed = false } = {}) =>
  models.Application.create({
    cohortId: cohort.id, email, firstName: 'Ada', lastName: 'L',
    level, selfSelectedLevel: level, levelSource: 'self', status, source: 'public_link', responses: {},
    levelConfirmedAt: confirmed ? new Date() : null,
  });

async function account(email = 'ada@test.com') {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  return user;
}

const workTitles = async (userId) => {
  const tasks = await PoolTask().findAll({
    where: { menteeId: userId, status: { [require('sequelize').Op.ne]: 'cancelled' } },
    include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'] }],
  });
  return tasks.map((t) => t.roadmapTask?.title).sort();
};

const inRound = (clanId, userId) => models.ClanMembership.findOne({
  where: { clanId, userId, role: 'mentee', status: 'active' },
});

beforeEach(async () => {
  await seed.cleanDb();
  jest.clearAllMocks();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('accepting puts them in the round with their level\'s work', () => {
  it('places an applicant whose level nobody had confirmed, at the level they were accepted at', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort, { level: 'senior' });
    const user = await account();

    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);

    const membership = await inRound(clan.id, user.id);
    expect(membership).toBeTruthy();
    expect(membership.level).toBe('senior');
    expect(await workTitles(user.id)).toEqual(['Knowledge agent']);
    const record = await models.PoolMember.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(record.applicationId).toBe(application.id);
    // Accepting at a level is a human settling it.
    const after = await application.reload();
    expect(after.levelConfirmedAt).toBeTruthy();
    expect(after.levelConfirmedBy).toBe(ctx.admin.id);
  });

  it('places someone with no level yet, gives them nothing, and hands out work once a level is set', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort, { level: null });
    const user = await account();

    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);
    expect(await inRound(clan.id, user.id)).toBeTruthy();
    expect(await workTitles(user.id)).toEqual([]);

    await require('../../src/services/levelRecommendationService').confirmLevel(application.id, 'beginner', ctx.admin.id);
    await automation.afterLevelSettled(application.id);

    expect((await inRound(clan.id, user.id)).level).toBe('beginner');
    expect(await workTitles(user.id)).toEqual(['Foundations']);
  });

  it('moves their work when their level changes after they joined', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort, { level: 'beginner' });
    const user = await account();
    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);

    await application.update({ level: 'senior' });
    await expect(automation.syncLevelFromApplication(application.id)).resolves.not.toThrow();

    expect((await inRound(clan.id, user.id)).level).toBe('senior');
    expect(await workTitles(user.id)).toContain('Knowledge agent');
  });
});

describe('accepted before they had an account', () => {
  it('finishes a bare membership left by an invitation that named the round', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort, { level: 'beginner', status: 'accepted' });
    const user = await account();
    // What registering with the round on the invitation used to leave behind.
    await models.ClanMembership.create({ clanId: clan.id, userId: user.id, role: 'mentee', status: 'active' });

    await automation.placeAcceptedForUser(user.id);

    expect((await inRound(clan.id, user.id)).level).toBe('beginner');
    expect(await workTitles(user.id)).toEqual(['Foundations']);
    const record = await models.PoolMember.findOne({ where: { clanId: clan.id, userId: user.id } });
    expect(record).toBeTruthy();
    expect(record.applicationId).toBe(application.id);
  });

  it('lets an account already placed on accept open its invitation without "already a mentee"', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort);
    const user = await account();
    await applicationService.acceptApplication(application.id, { clanId: clan.id }, ctx.admin.id);
    expect(await inRound(clan.id, user.id)).toBeTruthy();

    const { generateRandomToken, hashToken } = require('../../src/utils/jwt');
    const raw = generateRandomToken();
    const invite = await models.RegistrationInvite.findByPk((await application.reload()).inviteId);
    await invite.update({ tokenHash: hashToken(raw) });

    await expect(authService.acceptRegistrationInvite(user, raw)).resolves.toMatchObject({ clanId: clan.id });
    expect(await models.ClanMembership.count({ where: { clanId: clan.id, userId: user.id, role: 'mentee' } })).toBe(1);
    expect(await workTitles(user.id)).toEqual(['Foundations']);
  });
});

describe('attaching a round to an intake', () => {
  it('takes everyone already accepted, at their level, and nobody still under review', async () => {
    const clan = await round();
    const cohort = await intake(null);
    await applicant(cohort, { email: 'ada@test.com', level: 'senior', status: 'accepted' });
    await applicant(cohort, { email: 'bo@test.com', level: 'beginner', status: 'under_review' });
    const ada = await account('ada@test.com');
    const bo = await account('bo@test.com');

    await poolClanService.attachToIntake(clan.id, cohort.id, ctx.admin);

    expect((await inRound(clan.id, ada.id)).level).toBe('senior');
    expect(await workTitles(ada.id)).toEqual(['Knowledge agent']);
    expect(await inRound(clan.id, bo.id)).toBeNull();
  });
});

describe('what placement leaves alone', () => {
  it('does not bring back somebody an admin took out of the round', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort);
    const user = await account();
    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);
    await clanService.removeMember(clan.id, user.id, 'mentee');

    const out = await automation.placeIntoPoolClan(application.id);

    expect(out).toMatchObject({ placed: false, reason: 'left_the_round' });
    expect(await inRound(clan.id, user.id)).toBeNull();
  });

  it('does not hand back work an admin took from somebody already in the round', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const application = await applicant(cohort);
    const user = await account();
    await applicationService.acceptApplication(application.id, {}, ctx.admin.id);
    await PoolTask().update({ status: 'cancelled' }, { where: { menteeId: user.id, clanId: clan.id } });

    await automation.placeIntoPoolClan(application.id);   // a replay: invite opened, re-accept…

    expect(await workTitles(user.id)).toEqual([]);
  });

  it('does not also put them in the round when the admin placed them in a clan on accept', async () => {
    const clan = await round();
    const cohort = await intake(clan.id);
    const team = await models.Clan.create({ programId: ctx.program.id, name: 'Team A', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id });
    const application = await applicant(cohort);
    const user = await account();

    await applicationService.acceptApplication(application.id, { clanId: team.id }, ctx.admin.id);

    expect(await inRound(clan.id, user.id)).toBeNull();
    const invite = await models.RegistrationInvite.findByPk((await application.reload()).inviteId);
    expect(invite.clanId).toBe(team.id);
  });
});

describe('an intake with no round', () => {
  it('accepting is an invitation and nothing more', async () => {
    const cohort = await intake(null);
    const application = await applicant(cohort);
    const user = await account();

    const out = await applicationService.acceptApplication(application.id, {}, ctx.admin.id);

    expect(out.invite).toBeTruthy();
    expect((await application.reload()).status).toBe('accepted');
    expect(await models.ClanMembership.count({ where: { userId: user.id, role: 'mentee' } })).toBe(0);
    await expect(automation.placeIntoPoolClan(application.id)).resolves.toMatchObject({ placed: false, reason: 'no_round_attached' });
  });

  it('places them straight into the clan the admin picks from the intake', async () => {
    const cohort = await intake(null);
    const team = await models.Clan.create({ programId: ctx.program.id, name: 'Team A', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id });
    const application = await applicant(cohort);
    await applicationService.acceptApplication(application.id, { clanId: team.id }, ctx.admin.id);

    const invite = await models.RegistrationInvite.findByPk((await application.reload()).inviteId);
    expect(invite.clanId).toBe(team.id);
  });
});
