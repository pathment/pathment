'use strict';

/**
 * An admin can review a round's work from the round.
 *
 * The old pool had this screen. When a round became a clan the screen was not
 * carried across — the round pointed at the clan's own review instead, which
 * is right in principle and useless in practice, because the two live rounds
 * carry no mentors at all (the migration had none to copy: an old pool had no
 * mentor roster, admins reviewed it). So an admin reading "3 waiting for a
 * review" on their round had nowhere to do one.
 *
 * The reviewing itself is still the shared engine. This is only about finding
 * the work in a round and proving it belongs to the round acting on it.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const clanService = require('../../src/services/clanService');
const poolClanService = require('../../src/services/poolClanService');
const review = require('../../src/services/poolClanReviewService');

const PoolTask = () => models.AssignedTask.scope('withPoolWork');
let ctx;

async function round(name = 'Spring round') {
  const clan = await poolClanService.createRound({
    programId: ctx.program.id, name, leadMentorId: ctx.mentor.id,
  }, ctx.admin);
  const roadmap = await seed.createRoadmap({ programId: ctx.program.id, createdBy: ctx.admin.id, name: `${name} work` });
  const step = await seed.createRoadmapTask({ roadmapId: roadmap.id, title: 'Foundations' });
  await step.update({ difficulty: 'hard' });
  await poolClanService.setLevelRules(clan.id, [{ level: 'beginner', roadmapId: roadmap.id }], ctx.admin);
  return clan;
}

async function candidateWhoHandedIn(clan, email) {
  const user = await seed.createUser({ role: 'mentee', email });
  await models.MenteeProfile.destroy({ where: { userId: user.id } });
  await clanService.addMember(clan.id, { userId: user.id, role: 'mentee', level: 'beginner' }, ctx.admin);
  const task = await PoolTask().findOne({ where: { clanId: clan.id, menteeId: user.id } });
  await task.update({ status: 'submitted' });
  const submission = await models.TaskSubmission.create({
    assignedTaskId: task.id, menteeId: user.id, submissionText: 'Here it is', status: 'pending',
    version: 1, submittedAt: new Date(),
  });
  return { user, task, submission };
}

beforeEach(async () => {
  await seed.cleanDb();
  const admin = await seed.createAdmin();
  const mentor = await seed.createMentor();
  const program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  ctx = { admin, mentor, program };
});

describe('the queue', () => {
  it('lists what is waiting, with who handed it in and what it is worth', async () => {
    const clan = await round();
    const { user } = await candidateWhoHandedIn(clan, 'ada@test.com');

    const queue = await review.queue(clan.id);

    expect(queue).toHaveLength(1);
    // The mentor approvals shape, so the round opens the same review screen.
    expect(queue[0]).toMatchObject({ title: 'Foundations', version: 1, level: 'beginner' });
    expect(queue[0].mentee).toMatchObject({ id: user.id });
    expect(queue[0].submissionText).toBe('Here it is');
    expect(Array.isArray(queue[0].files)).toBe(true);
    expect(queue[0].criteria).toBeDefined();
    // Worth what this ROUND says, not the programme's standard points.
    expect(queue[0].maxPoints).toBe(poolClanService.difficultyPoints(clan).hard);
  });

  it('shows only the newest version of a piece of work', async () => {
    const clan = await round();
    const { user, task } = await candidateWhoHandedIn(clan, 'ada@test.com');
    await models.TaskSubmission.create({
      assignedTaskId: task.id, menteeId: user.id, submissionText: 'Second go', status: 'pending',
      version: 2, submittedAt: new Date(),
    });

    const queue = await review.queue(clan.id);

    expect(queue).toHaveLength(1);
    expect(queue[0].version).toBe(2);
  });

  it('never shows another round\'s work', async () => {
    const mine = await round('Mine');
    const theirs = await round('Theirs');
    await candidateWhoHandedIn(theirs, 'bo@test.com');

    expect(await review.queue(mine.id)).toEqual([]);
    expect(await review.queue(theirs.id)).toHaveLength(1);
  });

  it('refuses a clan that is not a round', async () => {
    const ordinary = await models.Clan.create({
      programId: ctx.program.id, name: 'Ordinary', createdBy: ctx.admin.id, leadMentorId: ctx.mentor.id,
    });
    await expect(review.queue(ordinary.id)).rejects.toThrow(/selection round/i);
  });
});

describe('reviewing one', () => {
  it('approves it with a rating, and the round sees it as reviewed', async () => {
    const clan = await round();
    const { submission, task } = await candidateWhoHandedIn(clan, 'ada@test.com');

    await review.review(clan.id, submission.id, {
      rating: 4, decision: 'approved', feedbackText: 'Solid.',
    }, ctx.admin);

    const feedback = await models.TaskFeedback.findOne({ where: { assignedTaskId: task.id } });
    expect(feedback).toBeTruthy();
    expect(Number(feedback.rating)).toBe(4);
    expect(feedback.isApproved).toBe(true);
    expect(await review.queue(clan.id)).toEqual([]);
  });

  it('insists on a rating, because the score is built from it', async () => {
    const clan = await round();
    const { submission } = await candidateWhoHandedIn(clan, 'ada@test.com');

    await expect(review.review(clan.id, submission.id, {
      decision: 'approved', feedbackText: 'Looks fine',
    }, ctx.admin)).rejects.toThrow(/rating/i);
  });

  it('insists on saying what to change when sending it back', async () => {
    const clan = await round();
    const { submission } = await candidateWhoHandedIn(clan, 'ada@test.com');

    await expect(review.review(clan.id, submission.id, {
      rating: 1, decision: 'changes',
    }, ctx.admin)).rejects.toThrow(/what needs to change/i);
  });

  it('will not review a submission from another round', async () => {
    const mine = await round('Mine');
    const theirs = await round('Theirs');
    const { submission } = await candidateWhoHandedIn(theirs, 'bo@test.com');

    await expect(review.review(mine.id, submission.id, {
      rating: 4, decision: 'approved', feedbackText: 'x',
    }, ctx.admin)).rejects.toThrow(/not part of this round/i);
  });

  it('will not let somebody review their own work', async () => {
    const clan = await round();
    const { user, submission } = await candidateWhoHandedIn(clan, 'ada@test.com');

    await expect(review.review(clan.id, submission.id, {
      rating: 5, decision: 'approved', feedbackText: 'great',
    }, user)).rejects.toThrow(/your own work/i);
  });
});
