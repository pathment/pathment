'use strict';

/**
 * A level can be given several pieces of work, from more than one place.
 *
 * Work by level now opens the mentor's Assign a task drawer: pick steps from a
 * roadmap, or write a piece. Each is given to everybody at the level at once
 * and to anybody who joins at it later. Steps picked from a programme roadmap
 * are pointed at, never copied and never deleted from that roadmap.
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
    where: { menteeId: userId, status: { [require('sequelize').Op.ne]: 'cancelled' } },
    include: [{ model: models.RoadmapTask, as: 'roadmapTask', attributes: ['title'] }],
  });
  return tasks.map((t) => t.roadmapTask?.title).sort();
};

async function programmeRoadmap() {
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: 'Web basics' });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'HTML', taskOrder: 1 });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'CSS', taskOrder: 2 });
  await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'JavaScript', taskOrder: 3 });
  return roadmap;
}

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

it('gives picked steps and written work to the level, now and to later joiners', async () => {
  const clan = await round();
  const roadmap = await programmeRoadmap();
  const early = await candidate(clan, 'early@test.com', 'beginner');
  const other = await candidate(clan, 'other@test.com', 'advanced');

  await poolClanService.addLevelSteps(clan.id, { level: 'beginner', roadmapId: roadmap.id, stepIndexes: [0, 2] }, ctx.admin);
  await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Build a landing page', type: 'project', dueOffsetDays: 5 }, ctx.admin);

  expect(await titlesFor(early.id)).toEqual(['Build a landing page', 'HTML', 'JavaScript']);
  expect(await titlesFor(other.id)).toEqual([]);

  const late = await candidate(clan, 'late@test.com', 'beginner');
  expect(await titlesFor(late.id)).toEqual(['Build a landing page', 'HTML', 'JavaScript']);

  // Two rules for the level: the picked roadmap, and the round's own.
  const rules = poolClanService.levelRules(await models.Clan.findByPk(clan.id)).filter((r) => r.level === 'beginner');
  expect(rules).toHaveLength(2);
  expect(rules.find((r) => r.roadmapId === roadmap.id).stepIndexes).toEqual([0, 2]);
  expect(rules.some((r) => r.own)).toBe(true);

  // Every piece is scored.
  const items = await poolClanService.workItems(await models.Clan.findByPk(clan.id));
  expect(items.map((w) => w.title).sort()).toEqual(['Build a landing page', 'HTML', 'JavaScript']);
});

it('widens a rule when more steps come from the same roadmap', async () => {
  const clan = await round();
  const roadmap = await programmeRoadmap();
  await poolClanService.addLevelSteps(clan.id, { level: 'beginner', roadmapId: roadmap.id, stepIndexes: [0] }, ctx.admin);
  await poolClanService.addLevelSteps(clan.id, { level: 'beginner', roadmapId: roadmap.id, stepIndexes: [1] }, ctx.admin);

  const rules = poolClanService.levelRules(await models.Clan.findByPk(clan.id));
  expect(rules).toHaveLength(1);
  expect(rules[0].stepIndexes).toEqual([0, 1]);
});

it('takes a picked step off the level without deleting it from the programme roadmap', async () => {
  const clan = await round();
  const roadmap = await programmeRoadmap();
  const user = await candidate(clan, 'ada@test.com', 'beginner');
  await poolClanService.addLevelSteps(clan.id, { level: 'beginner', roadmapId: roadmap.id, stepIndexes: [0, 1] }, ctx.admin);

  const css = await models.RoadmapTask.findOne({ where: { roadmapId: roadmap.id, title: 'CSS' } });
  await poolClanService.removeWork(clan.id, css.id, ctx.admin, { level: 'beginner' });

  expect(await models.RoadmapTask.findByPk(css.id)).not.toBeNull();
  expect(await titlesFor(user.id)).toEqual(['HTML']);
  const rules = poolClanService.levelRules(await models.Clan.findByPk(clan.id));
  expect(rules[0].stepIndexes).toEqual([0]);
});

it('keeps the work a level picked when written work is added to it', async () => {
  const clan = await round();
  const roadmap = await programmeRoadmap();
  await poolClanService.addLevelSteps(clan.id, { level: 'beginner', roadmapId: roadmap.id, stepIndexes: [0] }, ctx.admin);
  await poolClanService.addWork(clan.id, { level: 'beginner', title: 'Write a README' }, ctx.admin);

  // The written work went on the round's own roadmap, not the programme's.
  expect(await models.RoadmapTask.count({ where: { roadmapId: roadmap.id } })).toBe(3);
  const rules = poolClanService.levelRules(await models.Clan.findByPk(clan.id));
  expect(rules.map((r) => r.roadmapId)).toContain(roadmap.id);
  expect(rules).toHaveLength(2);
});

it('refuses written work a step cannot carry', async () => {
  const clan = await round();
  await expect(poolClanService.addWork(clan.id, { level: 'beginner', title: 'A quiz', type: 'quiz' }, ctx.admin))
    .rejects.toThrow(/can be/);
});
