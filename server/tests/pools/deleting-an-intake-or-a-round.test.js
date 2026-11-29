'use strict';

/**
 * Deleting test data, and refusing to delete the other kind.
 *
 * Nothing deleted an intake or a round, so a workspace accumulated both with
 * no way to tell an admin which were real. The foreign keys make this worth
 * testing rather than assuming: memberships, tasks and submissions are all
 * SET NULL, so a naive delete leaves them behind pointing at nothing, and
 * badges are RESTRICT, so it refuses outright.
 *
 * The refusal is the other half. An intake people enrolled through, or a
 * round whose candidates were placed, is not test data — it says so, and
 * `force` is how somebody who means it goes past that.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const deletion = require('../../src/services/intakeDeletionService');

const PoolTask = () => models.AssignedTask.scope('withPoolWork');
let ctx;

async function round() {
  const clan = await poolClanService.createRound({
    programId: ctx.program.id, name: 'Spring round', leadMentorId: ctx.mentor.id,
  }, ctx.admin);
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: 'L1' });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'Foundations' });
  await poolClanService.setLevelRules(clan.id, [{ level: 'beginner', roadmapId: roadmap.id }], ctx.admin);
  return clan;
}

const candidate = async (clan, email) => {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(clan.id, { userId: user.id, role: 'mentee', level: 'beginner' }, ctx.admin);
  return user;
};

const intake = () => models.Cohort.create({
  programId: ctx.program.id, name: 'Spring intake', status: 'open',
  levels: [{ key: 'beginner', label: 'Beginner' }], intakeFormSchema: [],
});

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('an intake', () => {
  it('says what would go before anything goes', async () => {
    const cohort = await intake();
    await models.Application.create({
      cohortId: cohort.id, email: 'ada@test.com', status: 'accepted', source: 'public_link', responses: {},
    });
    await models.Application.create({
      cohortId: cohort.id, email: 'bo@test.com', status: 'pending', source: 'public_link', responses: {},
    });

    const out = await deletion.previewCohort(cohort.id);

    expect(out).toMatchObject({ kind: 'intake', name: 'Spring intake' });
    expect(out.counts).toMatchObject({ applications: 2, accepted: 1 });
    expect(out.blockers).toEqual([]);
  });

  it('takes its applications and their attempts with it', async () => {
    const cohort = await intake();
    const application = await models.Application.create({
      cohortId: cohort.id, email: 'ada@test.com', status: 'pending', source: 'public_link', responses: {},
    });
    const assessment = await models.Assessment.create({ title: 'Paper', createdBy: ctx.admin.id, status: 'published' });
    await models.CohortAssessment.create({ cohortId: cohort.id, assessmentId: assessment.id, level: null });
    await models.AssessmentSubmission.create({
      assessmentId: assessment.id, applicationId: application.id, status: 'submitted', answers: {},
    });

    await deletion.deleteCohort(cohort.id, {}, ctx.admin);

    expect(await models.Cohort.findByPk(cohort.id)).toBeNull();
    expect(await models.Application.count({ where: { email: 'ada@test.com' } })).toBe(0);
    expect(await models.AssessmentSubmission.count()).toBe(0);
    expect(await models.CohortAssessment.count()).toBe(0);
    // The paper itself is library content and belongs to nobody's intake.
    expect(await models.Assessment.findByPk(assessment.id)).toBeTruthy();
  });

  it('refuses one people actually enrolled through, and says why', async () => {
    const cohort = await intake();
    const mentee = await seed.createMentee();
    await models.Enrollment.create({
      menteeId: mentee.id, programId: ctx.program.id, cohortId: cohort.id, status: 'active', enrolledAt: new Date(),
    });

    await expect(deletion.deleteCohort(cohort.id, {}, ctx.admin)).rejects.toThrow(/enrolled/i);
    expect(await models.Cohort.findByPk(cohort.id)).toBeTruthy();
  });

  it('goes anyway when told to, and leaves the enrollment alone', async () => {
    const cohort = await intake();
    const mentee = await seed.createMentee();
    const enrollment = await models.Enrollment.create({
      menteeId: mentee.id, programId: ctx.program.id, cohortId: cohort.id, status: 'active', enrolledAt: new Date(),
    });

    await deletion.deleteCohort(cohort.id, { force: true }, ctx.admin);

    expect(await models.Cohort.findByPk(cohort.id)).toBeNull();
    const still = await models.Enrollment.findByPk(enrollment.id);
    expect(still).toBeTruthy();
    expect(still.cohortId).toBeNull();
  });

  it('leaves the round it fed standing, simply fed by nothing', async () => {
    const clan = await round();
    const cohort = await intake();
    await cohort.update({ poolClanId: clan.id });

    await deletion.deleteCohort(cohort.id, {}, ctx.admin);

    expect(await models.Clan.findByPk(clan.id)).toBeTruthy();
  });
});

describe('a round', () => {
  it('counts its candidates and their work first', async () => {
    const clan = await round();
    await candidate(clan, 'ada@test.com');

    const out = await deletion.previewRound(clan.id);

    expect(out).toMatchObject({ kind: 'round', name: 'Spring round' });
    expect(out.counts.candidates).toBe(1);
    expect(out.counts.work).toBe(1);
    expect(out.blockers).toEqual([]);
  });

  it('leaves nothing behind pointing at a round that is gone', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com');
    const task = await PoolTask().findOne({ where: { clanId: clan.id } });
    await models.TaskSubmission.create({
      assignedTaskId: task.id, menteeId: ada.id, submissionText: 'here it is', status: 'pending',
    });

    await deletion.deleteRound(clan.id, {}, ctx.admin);

    expect(await models.Clan.findByPk(clan.id)).toBeNull();
    expect(await models.PoolMember.count()).toBe(0);
    expect(await PoolTask().count()).toBe(0);
    expect(await models.TaskSubmission.count()).toBe(0);
    expect(await models.ClanMembership.count({ where: { clanId: clan.id } })).toBe(0);
    // The person is a person, not part of the round.
    expect(await models.User.findByPk(ada.id)).toBeTruthy();
  });

  it('refuses when somebody was placed out of it', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com');
    await models.PoolMember.update(
      { decision: 'selected', placedAt: new Date() },
      { where: { clanId: clan.id, userId: ada.id } },
    );

    await expect(deletion.deleteRound(clan.id, {}, ctx.admin)).rejects.toThrow(/placed/i);
    expect(await models.Clan.findByPk(clan.id)).toBeTruthy();
  });

  it('goes anyway when forced', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com');
    await models.PoolMember.update(
      { decision: 'selected', placedAt: new Date() },
      { where: { clanId: clan.id, userId: ada.id } },
    );

    await deletion.deleteRound(clan.id, { force: true }, ctx.admin);

    expect(await models.Clan.findByPk(clan.id)).toBeNull();
  });

  it('will not delete an ordinary clan through this door', async () => {
    const ordinary = await models.Clan.create({
      programId: ctx.program.id, name: 'Ordinary', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
    });
    await expect(deletion.deleteRound(ordinary.id, { force: true }, ctx.admin)).rejects.toThrow(/selection round/i);
    expect(await models.Clan.findByPk(ordinary.id)).toBeTruthy();
  });
});
