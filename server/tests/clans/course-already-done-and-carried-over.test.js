'use strict';

/**
 * What a mentee already has of a course, before and after it is assigned.
 *
 *   - progress made before the task existed is read on first view and shown
 *     module by module, with what was done before the task marked as such;
 *   - a course finished here, on Edorax, or through another organization is
 *     never silently given again: COURSE_ALREADY_COMPLETED until the assigner
 *     sends `force` (another organization's seat cannot be forced);
 *   - the drawer's standing check says the same thing before anyone submits;
 *   - the worker retries a task Edorax calls finished but Pathment left open;
 *   - a seat missing a progress record is looked up by course + learner;
 *   - the pool/round path shares an existing seat instead of re-enrolling.
 *
 * Edorax is faked at the HTTP boundary, as in course-parts-share-a-seat.test.js.
 */

const { models, sequelize } = require('../../src/db');
const seed = require('../helpers/seed');
const taskService = require('../../src/services/taskService');
const courseService = require('../../src/services/courseService');
const externalAppService = require('../../src/services/externalAppService');
const organizationService = require('../../src/services/organizationService');
const { runWithRequestContext, getRequestContext } = require('../../src/utils/auditContext');

const KEYS = { accessKey: 'edx_access_key_1234', secretKey: 'edx_secret_key_5678' };
const COURSE = {
  course_id: 'cmsolve0000000000000000001', course_slug: 'solve-the-real-problem', title: 'Solve the Real Problem',
  description: 'Questions, causes and systems thinking', price: 0, currency: 'USD', pricing_type: 'FREE', status: 'PUBLISHED',
  expires_at: null, available_enrollment_count: 50,
};
const MODULES = [
  { id: 'm1', key: 'why-things-happen', title: '01 Why things happen', order: 1, chapters: [{ id: 'c1' }] },
  { id: 'm2', key: 'correlation', title: '02 Correlation, cause and hidden factors', order: 2, chapters: [{ id: 'c2' }] },
  { id: 'm4', key: 'root-causes', title: '04 Finding root causes', order: 4, chapters: [{ id: 'c4' }] },
  { id: 'm5', key: 'detective', title: '05 Solve it like a detective', order: 5, chapters: [{ id: 'c5' }] },
];

let calls;
let edorax;
let held;
let moduleStatus; // key → status Edorax reports
const realFetch = global.fetch;
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function fakeFetch(input, init = {}) {
  const url = new URL(String(input));
  if (url.origin !== 'http://edorax.test') return realFetch(input, init);
  const call = {
    method: init.method || 'GET',
    path: url.pathname.replace('/integrations/v1', ''),
    query: Object.fromEntries(url.searchParams),
    body: init.body ? JSON.parse(init.body) : null,
  };
  calls.push(call);
  const key = `${call.method} ${call.path.startsWith('/courses/') && call.path.endsWith('/outline') ? '/courses/:id/outline' : call.path}`;
  const handler = edorax[key];
  if (!handler) return Promise.resolve(json(404, { error: 'Not found' }));
  const answer = handler(call);
  return Promise.resolve(json(answer[0], answer[1]));
}
const callsTo = (key) => calls.filter((c) => `${c.method} ${c.path}` === key);

let mentor;
let mentee;

beforeAll(() => { global.fetch = fakeFetch; });
afterAll(() => { global.fetch = realFetch; });

beforeEach(async () => {
  await seed.cleanDb();
  await sequelize.query('TRUNCATE course_enrollments, organization_apps CASCADE');
  calls = [];
  held = new Map();
  moduleStatus = {};
  edorax = {
    'GET /connection': () => [200, { connected: true, organization_slug: 'pathment', organization_name: 'Pathment' }],
    'GET /courses': () => [200, { courses: [COURSE] }],
    'GET /courses/:id/outline': () => [200, { course_id: COURSE.course_id, lock_scope: 'MODULE', sequential: true, modules: MODULES }],
    'POST /enrollments': (call) => {
      const e = {
        enrollment_id: `enr_${held.size + 1}`, course_id: call.body.course_id, learner_email: call.body.student_email,
        lifecycle: 'ACTIVE', external_assignment_id: call.body.external_assignment_id,
      };
      held.set(e.external_assignment_id, e);
      return [201, { ...e, created: true }];
    },
    'GET /enrollments': (call) => {
      const e = call.query.external_assignment_id
        ? held.get(call.query.external_assignment_id)
        : [...held.values()].find((x) => x.course_id === call.query.course_id && x.learner_email === call.query.learner_email && x.lifecycle !== 'CANCELLED');
      return e ? [200, { enrollment: e }] : [404, { error: 'No enrollment' }];
    },
    'POST /enrollments/cancel': (call) => {
      // Edorax falls back to course + email when the assignment id is not its own.
      const e = held.get(call.body.external_assignment_id)
        || [...held.values()].find((x) => x.course_id === call.body.course_id && x.learner_email === call.body.email);
      if (e) e.lifecycle = 'CANCELLED';
      return [200, { cancelled: true }];
    },
    'GET /progress': () => [200, progressReport()],
  };

  const admin = await seed.createAdmin();
  mentor = await seed.createMentor({ email: 'mentor@test.com' });
  mentee = await seed.createMentee({ email: 'ada@test.com' });
  const program = await seed.createProgram({ createdBy: admin.id });
  await seed.createClan({ programId: program.id, leadMentor: mentor, mentees: [mentee], name: 'Clan' });

  const [app] = await models.ExternalApp.findOrCreate({
    where: { integrationKey: 'buildment' },
    defaults: { name: 'EdoraX', type: 'course', integrationKey: 'buildment', backendUrl: 'http://edorax.test' },
  });
  await app.update({ backendUrl: 'http://edorax.test', isActive: true });
  await externalAppService.connect(admin, null, app.id, KEYS);
  calls = [];
});


let overall;
let finished;
let learnerStatus; // what GET /learners/course-status answers, or null for 404
function progressReport() {
  return {
    lifecycle: finished ? 'COMPLETED' : 'ACTIVE', status: finished ? 'COMPLETED' : (overall ? 'IN_PROGRESS' : 'NOT_STARTED'),
    completed: finished, overall_progress: finished ? 100 : overall,
    completed_lessons: 1, total_lessons: 4,
    modules: MODULES.map((m) => ({
      id: m.id, key: m.key, title: m.title, order: m.order, status: moduleStatus[m.key] || 'NOT_STARTED',
      progress_percent: moduleStatus[m.key] === 'COMPLETED' ? 100 : 0,
      completed_chapters: moduleStatus[m.key] === 'COMPLETED' ? 1 : 0, total_chapters: 1,
      chapters: [{ id: `c-${m.key}`, completed_at: moduleStatus[m.key] === 'COMPLETED' ? '2026-01-05T10:00:00.000Z' : null }],
    })),
  };
}

beforeEach(() => {
  overall = 0;
  finished = false;
  learnerStatus = null;
  edorax['GET /learners/course-status'] = () => (learnerStatus ? [200, learnerStatus] : [404, { error: 'Not found' }]);
});

const assign = (extra = {}, course = {}) => taskService.createCustomTask({
  menteeId: mentee.id, title: 'Solve the Real Problem', type: 'course', difficulty: 'medium',
  course: { courseId: COURSE.course_id, ...course },
  ...extra,
}, mentor.id);
const rowOf = (task) => models.CourseEnrollment.findOne({ where: { assignedTaskId: task.id } });
const statusOf = async (task) => (await models.AssignedTask.findByPk(task.id)).status;

describe('progress made before the task existed', () => {
  it('is read on first view, not stamped fresh, and shown module by module', async () => {
    overall = 40;
    moduleStatus = { 'why-things-happen': 'COMPLETED' };
    const task = await assign();
    expect((await rowOf(task)).lastSyncedAt).toBeNull();

    const shown = await courseService.getForTask(task.id, mentor);
    expect(shown.overallProgress).toBe(40);
    expect(shown.moduleScope).toBeNull();
    expect(shown.moduleProgress).toHaveLength(MODULES.length);
    expect(shown.moduleProgress[0]).toMatchObject({ key: 'why-things-happen', status: 'COMPLETED', doneBefore: true });
    expect(shown.moduleProgress[1]).toMatchObject({ key: 'correlation', status: 'NOT_STARTED', doneBefore: false });
    expect(await statusOf(task)).toBe('in_progress');
  });
});

describe('a course the mentee already finished', () => {
  it('here: refused with COURSE_ALREADY_COMPLETED, given on purpose with force, on the same seat', async () => {
    const first = await assign();
    finished = true;
    await courseService.sync(await rowOf(first));
    expect(await statusOf(first)).toBe('completed');

    await expect(assign()).rejects.toMatchObject({ code: 'COURSE_ALREADY_COMPLETED' });
    const again = await assign({}, { force: true });
    expect(callsTo('POST /enrollments')).toHaveLength(1);
    await courseService.sync(await rowOf(again));
    expect(await statusOf(again)).toBe('completed');
  });

  it('on Edorax with no task here: refused, then forced', async () => {
    learnerStatus = { state: 'COMPLETED', lifecycle: 'COMPLETED', through: 'DIRECT', percent_complete: 100, completed_at: '2026-02-01T00:00:00.000Z' };
    await expect(assign()).rejects.toMatchObject({ code: 'COURSE_ALREADY_COMPLETED' });
    expect(callsTo('POST /enrollments')).toHaveLength(0);
    await assign({}, { force: true });
    expect(callsTo('POST /enrollments')).toHaveLength(1);
  });

  it('through another organization: cannot be forced', async () => {
    learnerStatus = { state: 'COMPLETED', lifecycle: 'COMPLETED', through: 'ANOTHER_ORGANIZATION', percent_complete: 100 };
    await expect(assign()).rejects.toMatchObject({ code: 'COURSE_ENROLLED_ELSEWHERE' });
  });

  it('an older Edorax without the status endpoint still assigns', async () => {
    delete edorax['GET /learners/course-status'];
    await assign();
    expect(callsTo('POST /enrollments')).toHaveLength(1);
  });
});

describe('standing, shown before assigning', () => {
  // The standing check names "not this workspace", so it runs inside a request's workspace.
  const standingOf = async () => {
    const organizationId = await organizationService.currentId();
    return runWithRequestContext({ ...getRequestContext(), organizationId },
      () => courseService.standing(COURSE.course_id, [mentee.id], mentor));
  };

  it('refuses a course this workspace cannot assign', async () => {
    const organizationId = await organizationService.currentId();
    await expect(runWithRequestContext({ ...getRequestContext(), organizationId },
      () => courseService.standing('not-our-course', [mentee.id], mentor))).rejects.toThrow(/not available/);
  });

  it('says none, assigned, finished-on-Edorax and whether it can be forced', async () => {
    let result = await standingOf();
    expect(result.results[0]).toMatchObject({ state: 'none', canForce: true });

    await assign();
    result = await standingOf();
    expect(result.results[0]).toMatchObject({ state: 'assigned', where: 'this_workspace', canForce: false });

    learnerStatus = { state: 'COMPLETED', lifecycle: 'COMPLETED', through: 'ANOTHER_ORGANIZATION', percent_complete: 100 };
    await models.AssignedTask.update({ status: 'cancelled' }, { where: { menteeId: mentee.id } });
    result = await standingOf();
    expect(result.results[0]).toMatchObject({ state: 'completed', where: 'edorax', canForce: false });
  });
});

describe('the sync itself', () => {
  it('retries a task Edorax calls finished that Pathment left open', async () => {
    const task = await assign();
    await (await rowOf(task)).update({ lifecycle: 'COMPLETED', lastSyncedAt: new Date(0) });
    finished = true;
    await courseService.syncActive();
    expect(await statusOf(task)).toBe('completed');
  });

  it('with no progress record, looks the seat up by course and learner, not by this task\'s id', async () => {
    const task = await assign();
    delete edorax['GET /progress'];
    calls = [];
    await courseService.sync(await rowOf(task));
    const lookups = callsTo('GET /enrollments');
    expect(lookups).toHaveLength(1);
    expect(lookups[0].query).toMatchObject({ course_id: COURSE.course_id, learner_email: 'ada@test.com' });
  });

  it('the pool/round path refuses a second whole-course seat instead of re-pointing the first', async () => {
    await assign();
    const other = await taskService.createCustomTask({ menteeId: mentee.id, title: 'Reading', type: 'reading', difficulty: 'medium' }, mentor.id);
    const prepared = await courseService.prepare(COURSE.course_id, { checkSeats: false });
    calls = [];
    await expect(courseService.enrollForTask(other, prepared)).rejects.toMatchObject({ code: 'COURSE_ALREADY_ASSIGNED' });
    expect(callsTo('POST /enrollments')).toHaveLength(0);
  });
});
