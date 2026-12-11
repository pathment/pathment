'use strict';

/**
 * Deleting a clan from its Manage drawer.
 *
 * An empty clan goes at once. One with people in it refuses unless forced, and
 * a forced delete takes the clan and its memberships but leaves people their
 * accounts, enrollments and work: a task handed out in the clan survives with
 * no clan, as the database's SET NULL intends.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanDeletionService = require('../../src/services/clanDeletionService');

let ctx;

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('deleting a clan', () => {
  it('deletes an empty clan straight away', async () => {
    const clan = await seed.createClan({ programId: ctx.program.id, createdBy: ctx.admin.id, leadMentor: ctx.mentor, name: 'Spare' });

    const preview = await clanDeletionService.preview(clan.id);
    expect(preview).toMatchObject({ kind: 'clan', name: 'Spare', blockers: [] });
    expect(preview.counts).toMatchObject({ mentees: 0, mentors: 1 });

    await clanDeletionService.delete(clan.id, {}, ctx.admin);

    expect(await models.Clan.findByPk(clan.id)).toBeNull();
    expect(await models.ClanMembership.count({ where: { clanId: clan.id } })).toBe(0);
  });

  it('refuses a clan with mentees unless forced, and a forced delete keeps their work', async () => {
    const mentee = await seed.createMentee();
    const clan = await seed.createClan({ programId: ctx.program.id, createdBy: ctx.admin.id, leadMentor: ctx.mentor, mentees: [mentee] });
    const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id });
    const step = await seed.createRoadmapTask({ roadmapId: roadmap.id });
    const enrollment = await seed.createEnrollment({ menteeId: mentee.id, programId: ctx.program.id });
    const task = await seed.createAssignedTask({ menteeId: mentee.id, mentorId: ctx.mentor.id, enrollmentId: enrollment.id, roadmapTaskId: step.id });
    await task.update({ clanId: clan.id });

    const preview = await clanDeletionService.preview(clan.id);
    expect(preview.blockers.map((b) => b.key)).toEqual(['mentees']);
    await expect(clanDeletionService.delete(clan.id, {}, ctx.admin)).rejects.toMatchObject({ statusCode: 409 });
    expect(await models.Clan.findByPk(clan.id)).not.toBeNull();

    await clanDeletionService.delete(clan.id, { force: true }, ctx.admin);

    expect(await models.Clan.findByPk(clan.id)).toBeNull();
    expect(await models.ClanMembership.count({ where: { clanId: clan.id } })).toBe(0);
    expect(await models.User.findByPk(mentee.id)).not.toBeNull();
    const kept = await models.AssignedTask.findByPk(task.id);
    expect(kept).not.toBeNull();
    expect(kept.clanId).toBeNull();
  });
});
