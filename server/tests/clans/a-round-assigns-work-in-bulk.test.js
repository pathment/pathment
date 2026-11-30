'use strict';

/**
 * Give work to a lot of candidates at once.
 *
 * Giving work one candidate at a time is the whole job when a round has
 * twenty people in it: open a person, choose the work, close, open the next.
 * One call takes a roadmap or a piece of work typed on the spot, and a set of
 * candidates — everybody, one level, or a hand-picked few.
 *
 * It is idempotent per person, because the honest answer to "they already
 * have it" is to skip them and say so, not to hand them a second copy.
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

async function programmeRoadmap(name, titles) {
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name });
  for (const [i, title] of titles.entries()) {
    // eslint-disable-next-line no-await-in-loop
    await seed.createRoadmapTask({ roadmapId: roadmap.id, title, taskOrder: i + 1 });
  }
  return roadmap;
}

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('who gets it', () => {
  it('gives a roadmap to everybody in the round', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const bo = await candidate(clan, 'bo@test.com', 'senior');
    const roadmap = await programmeRoadmap('Foundations', ['One', 'Two']);

    const out = await poolClanService.assignWork(clan.id, { who: 'everyone', roadmapId: roadmap.id }, ctx.admin);

    expect(out.assigned).toBe(2);
    expect(await titlesFor(ada.id)).toEqual(['One', 'Two']);
    expect(await titlesFor(bo.id)).toEqual(['One', 'Two']);
  });

  it('gives it to one level only', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const bo = await candidate(clan, 'bo@test.com', 'senior');
    const roadmap = await programmeRoadmap('Foundations', ['One']);

    await poolClanService.assignWork(clan.id, { who: 'level', level: 'beginner', roadmapId: roadmap.id }, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['One']);
    expect(await titlesFor(bo.id)).toEqual([]);
  });

  it('gives it to a hand-picked few', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const bo = await candidate(clan, 'bo@test.com', 'beginner');
    const roadmap = await programmeRoadmap('Foundations', ['One']);

    await poolClanService.assignWork(clan.id, { userIds: [ada.id], roadmapId: roadmap.id }, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['One']);
    expect(await titlesFor(bo.id)).toEqual([]);
  });

  it('takes only the steps that were chosen', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    const roadmap = await programmeRoadmap('Foundations', ['One', 'Two', 'Three']);

    await poolClanService.assignWork(clan.id, {
      who: 'everyone', roadmapId: roadmap.id, stepIndexes: [0, 2],
    }, ctx.admin);

    expect(await titlesFor(ada.id)).toEqual(['One', 'Three']);
  });
});

describe('what they get', () => {
  it('takes a piece of work typed on the spot', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');

    const out = await poolClanService.assignWork(clan.id, {
      who: 'everyone',
      custom: { title: 'Write a postmortem', description: 'One page.', difficulty: 'hard', dueOffsetDays: 5 },
    }, ctx.admin);

    expect(out.assigned).toBe(1);
    expect(await titlesFor(ada.id)).toEqual(['Write a postmortem']);
    const task = await PoolTask().findOne({ where: { menteeId: ada.id } });
    const days = Math.round((new Date(task.dueDate) - Date.now()) / 86400000);
    expect(days).toBeGreaterThanOrEqual(4);
    expect(days).toBeLessThanOrEqual(5);
  });

  it('insists on being given something to assign', async () => {
    const clan = await round();
    await expect(poolClanService.assignWork(clan.id, { who: 'everyone' }, ctx.admin))
      .rejects.toThrow(/choose|work/i);
  });
});

describe('running it twice', () => {
  it('skips anybody who already holds it and says how many', async () => {
    const clan = await round();
    await candidate(clan, 'ada@test.com', 'beginner');
    const roadmap = await programmeRoadmap('Foundations', ['One']);

    await poolClanService.assignWork(clan.id, { who: 'everyone', roadmapId: roadmap.id }, ctx.admin);
    const again = await poolClanService.assignWork(clan.id, { who: 'everyone', roadmapId: roadmap.id }, ctx.admin);

    expect(again.assigned).toBe(0);
    expect(again.alreadyHad).toBe(1);
    expect(await PoolTask().count({ where: { clanId: clan.id } })).toBe(1);
  });
});

describe('who it refuses', () => {
  it('will not assign in a clan that is not a round', async () => {
    const ordinary = await models.Clan.create({
      programId: ctx.program.id, name: 'Ordinary', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
    });
    await expect(poolClanService.assignWork(ordinary.id, { who: 'everyone', custom: { title: 'x' } }, ctx.admin))
      .rejects.toThrow(/selection round/i);
  });

  it('leaves out somebody who has withdrawn', async () => {
    const clan = await round();
    const ada = await candidate(clan, 'ada@test.com', 'beginner');
    await models.PoolMember.update({ decision: 'withdrawn' }, { where: { clanId: clan.id, userId: ada.id } });
    const roadmap = await programmeRoadmap('Foundations', ['One']);

    const out = await poolClanService.assignWork(clan.id, { who: 'everyone', roadmapId: roadmap.id }, ctx.admin);

    expect(out.assigned).toBe(0);
    expect(await titlesFor(ada.id)).toEqual([]);
  });
});
