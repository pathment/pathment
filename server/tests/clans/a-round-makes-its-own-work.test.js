'use strict';

/**
 * A round can be given work without building a roadmap first.
 *
 * Work by level only offered whole roadmaps from the programme, so setting up
 * a round meant leaving it, authoring a roadmap, and coming back — and if the
 * programme had none, there was nothing in the list at all and no way to add
 * one. The pool this replaced let you type a piece of work, say which level
 * it was for, and be done. That is what came back.
 *
 * Underneath it is still roadmap steps, because everything the round does —
 * assigning on join, each step's own "due N days after it reaches them",
 * scoring by difficulty — already runs on those. A round simply owns a
 * roadmap per level and appends to it.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');

const PoolTask = () => models.AssignedTask.scope('withPoolWork');
let ctx;

const round = () => poolClanService.createRound({
  programId: ctx.program.id, name: 'Spring round', leadMentorId: ctx.mentor.id,
}, ctx.admin);

const candidate = async (clan, email, level) => {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(clan.id, { userId: user.id, role: 'mentee', level }, ctx.admin);
  return user;
};

const titlesFor = async (userId) => {
  const tasks = await PoolTask().findAll({
    where: { menteeId: userId },
    include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'] }],
  });
  return tasks.map((t) => t.roadmapTask?.title).sort();
};

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('adding a piece of work', () => {
  it('creates it, aims it at the level, and sets that level up in one go', async () => {
    const clan = await round();

    const out = await poolClanService.addWork(clan.id, {
      level: 'beginner', title: 'Build a REST API', description: 'Any language.',
      difficulty: 'hard', dueOffsetDays: 10,
    }, ctx.admin);

    expect(out.step).toMatchObject({ title: 'Build a REST API', difficulty: 'hard', dueOffsetDays: 10 });
    const rules = poolClanService.levelRules(await models.Clan.findByPk(clan.id));
    expect(rules).toHaveLength(1);
    expect(rules[0].level).toBe('beginner');
    // The round owns the roadmap, so it is not something the admin had to make.
    const roadmap = await models.Roadmap.findByPk(rules[0].roadmapId);
    expect(roadmap.programId).toBe(ctx.program.id);
    expect(roadmap.name).toMatch(/Spring round/);
  });

  it('gives it to everyone already at that level, and to nobody else', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const bo = await candidate(clan, 'bo@test.com', 'senior');

    await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Build a REST API' }, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['Build a REST API']);
    expect(await titlesFor(bo.id)).toEqual([]);
  });

  it('gives it to somebody who joins at that level afterwards', async () => {
    const clan = await round();
    await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Build a REST API' }, ctx.admin);

    const late = await candidate(clan, 'late@test.com', 'beginner');

    expect(await titlesFor(late.id)).toEqual(['Build a REST API']);
  });

  it('adds a second piece to the same level rather than replacing the first', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');

    await poolClanService.addWork(clan.id, { level: 'beginner', title: 'First' }, ctx.admin);
    await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Second' }, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['First', 'Second']);
    expect(poolClanService.levelRules(await models.Clan.findByPk(clan.id))).toHaveLength(1);
  });

  it('counts each candidate\'s days from the day THEY joined', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');

    await poolClanService.addWork(clan.id, {
      level: 'beginner', title: 'Build a REST API', dueOffsetDays: 7,
    }, ctx.admin);

    const task = await PoolTask().findOne({ where: { menteeId: ada.id } });
    const days = Math.round((new Date(task.dueDate) - Date.now()) / 86400000);
    expect(days).toBeGreaterThanOrEqual(6);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('insists on a title and refuses nonsense difficulty or days', async () => {
    const clan = await round();
    await expect(poolClanService.addWork(clan.id, { level: 'beginner', title: '  ' }, ctx.admin))
      .rejects.toThrow(/title/i);
    await expect(poolClanService.addWork(clan.id, { level: 'beginner', title: 'x', difficulty: 'spicy' }, ctx.admin))
      .rejects.toThrow(/difficulty/i);
    await expect(poolClanService.addWork(clan.id, { level: 'beginner', title: 'x', dueOffsetDays: 0 }, ctx.admin))
      .rejects.toThrow(/days/i);
  });

  it('refuses on a clan that is not a round', async () => {
    const ordinary = await models.Clan.create({
      programId: ctx.program.id, name: 'Ordinary', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
    });
    await expect(poolClanService.addWork(ordinary.id, { level: 'beginner', title: 'x' }, ctx.admin))
      .rejects.toThrow(/selection round/i);
  });
});

describe('taking a piece of work away', () => {
  it('removes it from the level and cancels it for everyone who had it', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const { step } = await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Build a REST API' }, ctx.admin);
    await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Keep me' }, ctx.admin);

    await poolClanService.removeWork(clan.id, step.id, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['Keep me']);
    // The level keeps its rule, because it still has work.
    expect(poolClanService.levelRules(await models.Clan.findByPk(clan.id))).toHaveLength(1);
  });

  it('leaves work somebody already handed in alone', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const { step } = await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Build a REST API' }, ctx.admin);
    const task = await PoolTask().findOne({ where: { menteeId: ada.id } });
    await task.update({ status: 'submitted' });

    await poolClanService.removeWork(clan.id, step.id, ctx.admin);

    // Still theirs: cancelling a hand-in would erase what they did.
    expect((await task.reload()).status).toBe('submitted');
  });
});
