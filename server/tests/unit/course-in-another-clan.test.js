'use strict';

/**
 * A course open in another of the mentee's clans asks the mentor first, then
 * shares the seat. No database: the rows and the clan are stubbed, so these run
 * anywhere. The last test catches a helper being deleted while still called,
 * which the syntax check cannot see and which broke assigning in production.
 */

const fs = require('fs');
const { models } = require('../../src/db');
const courseService = require('../../src/services/courseService');

const row = (over = {}) => ({
  assignedTaskId: 't1', taskClanId: 'clan-b', leftBehind: true, taskStatus: 'assigned',
  moduleScope: null, overallProgress: 23.4, learnerEmail: 'learner@example.test', ...over,
});

describe('a course already open in another clan', () => {
  beforeEach(() => {
    jest.spyOn(models.Clan, 'findByPk').mockResolvedValue({ name: 'Clan B' });
  });
  afterEach(() => jest.restoreAllMocks());

  const holding = (...rows) => jest.spyOn(courseService, 'liveTasksOnCourse').mockResolvedValue(rows);

  it('asks first, naming the clan and the progress', async () => {
    holding(row());
    await expect(courseService.seatFor('m', 'c', null, { clanId: 'clan-a' })).rejects.toMatchObject({
      statusCode: 409, code: 'COURSE_ASSIGNED_IN_PREVIOUS_CLAN', message: expect.stringMatching(/in Clan B and is 23% through it/),
    });
  });

  it('shares the seat once the mentor confirms', async () => {
    const held = row();
    holding(held);
    await expect(courseService.seatFor('m', 'c', null, { clanId: 'clan-a', force: true })).resolves.toBe(held);
  });

  it('still refuses a second copy inside the same clan, even when confirmed', async () => {
    holding(row({ taskClanId: 'clan-a', leftBehind: false }));
    await expect(courseService.seatFor('m', 'c', null, { clanId: 'clan-a', force: true }))
      .rejects.toMatchObject({ code: 'COURSE_ALREADY_ASSIGNED' });
  });

  it('tells the assign drawer where it is and that it can be given here', async () => {
    holding(row());
    await expect(courseService._standingOne(null, 'org', 'c', 'm', 'clan-a')).resolves.toMatchObject({
      state: 'assigned', where: 'previous_clan', clanName: 'Clan B', progress: 23, canForce: true,
    });
  });
});

it('every method courseService calls on itself exists', () => {
  const source = fs.readFileSync(require.resolve('../../src/services/courseService'), 'utf8');
  const called = new Set([...source.matchAll(/\bthis\.(\w+)\(/g)].map((m) => m[1]));
  expect([...called].filter((name) => typeof courseService[name] !== 'function')).toEqual([]);
});
