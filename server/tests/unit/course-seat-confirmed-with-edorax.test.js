'use strict';

/**
 * A mentee's seat on a course is recorded in Pathment, and can be gone on
 * Edorax. Sharing that record without asking gave them a task whose course
 * never opened and never synced. Every path that shares a seat asks Edorax
 * first and enrolls again when the enrollment is missing. Nothing here needs a
 * database: the rows are stubbed and Edorax is faked.
 */

const { models } = require('../../src/db');
const courseService = require('../../src/services/courseService');
const buildmentClient = require('../../src/services/buildmentClient');

const { BuildmentError } = buildmentClient;
const COURSE = { courseId: 'c1', courseSlug: 'c', title: 'Course' };
const task = { id: 'new-task', menteeId: 'm', mentorId: 'boss', clanId: 'clan-a' };
let holder;
let recorded;

beforeEach(() => {
  recorded = [];
  holder = {
    courseId: 'c1', learnerEmail: 'ada@example.test', externalEnrollmentId: 'old', lifecycle: 'ACTIVE',
    update: jest.fn(async (patch) => Object.assign(holder, patch)),
  };
  jest.spyOn(courseService, 'seatFor').mockResolvedValue(holder);
  jest.spyOn(courseService, 'prepare').mockResolvedValue({ connection: { organizationId: 'org' }, course: COURSE });
  jest.spyOn(courseService, '_learnerEmail').mockResolvedValue('ada@example.test');
  jest.spyOn(courseService, '_call').mockImplementation((connection, run) => run({}));
  jest.spyOn(models.CourseEnrollment, 'create').mockImplementation(async (row) => { recorded.push(row); return row; });
  jest.spyOn(buildmentClient, 'enroll').mockResolvedValue({ enrollment_id: 'fresh', lifecycle: 'ACTIVE' });
});
afterEach(() => jest.restoreAllMocks());

const edoraxHas = (enrollment) => jest.spyOn(buildmentClient, 'findEnrollment').mockResolvedValue(enrollment);

const PATHS = [
  ['a mentor assigning', () => courseService.enrollAhead('c1', 'm', 'boss', { force: true })],
  ['a round assigning by itself', () => courseService.enrollForTask(task, { connection: { organizationId: 'org' }, course: COURSE })],
];

describe.each(PATHS)('%s a course on a seat Pathment already records', (name, assign) => {
  it('shares it without a second enrollment when Edorax still has it', async () => {
    edoraxHas({ enrollment_id: 'old', lifecycle: 'ACTIVE' });
    await assign();
    expect(buildmentClient.enroll).not.toHaveBeenCalled();
  });

  it.each([['missing', null], ['cancelled', { enrollment_id: 'old', lifecycle: 'CANCELLED' }]])('enrolls again when it is %s on Edorax', async (state, found) => {
    edoraxHas(found);
    await assign();
    expect(buildmentClient.enroll).toHaveBeenCalledTimes(1);
    expect(holder).toMatchObject({ externalEnrollmentId: 'fresh', lifecycle: 'ACTIVE' });
  });

  it('stops, and records nothing, when Edorax cannot be reached', async () => {
    jest.spyOn(buildmentClient, 'findEnrollment').mockRejectedValue(new BuildmentError('down', 503));
    await expect(assign()).rejects.toMatchObject({ isOperational: true, message: expect.not.stringMatching(/^down$/) });
    expect(buildmentClient.enroll).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });
});

it('the round\'s new task is recorded on the enrollment Edorax just made', async () => {
  edoraxHas(null);
  await PATHS[1][1]();
  expect(recorded).toEqual([expect.objectContaining({ assignedTaskId: 'new-task', externalEnrollmentId: 'fresh', lifecycle: 'ACTIVE' })]);
});
