'use strict';

/**
 * One course, given out in parts, on one seat.
 *
 * Qantara spreads a soft-skills course over two weeks and leaves some modules
 * optional: week 5 takes "Why things happen" and "Finding root causes", week 6
 * takes "Solve it like a detective", and "Correlation" is optional. Each part
 * is its own course task with a module scope. These pin what that must mean:
 *
 *   - the second part shares the learner's Edorax seat: no second enrollment;
 *   - a part completes when ITS modules are done, not the whole course;
 *   - parts never overlap, and a whole-course task stays on its own;
 *   - removing one part leaves the seat to the others; the last one releases it;
 *   - optional work never moves the progress bar;
 *   - a whole-course task works exactly as it always has.
 *
 * Edorax is faked at the HTTP boundary, as in course-assign-one-step.test.js.
 */

const { models, sequelize } = require('../../src/db');
const seed = require('../helpers/seed');
const taskService = require('../../src/services/taskService');
const courseService = require('../../src/services/courseService');
const externalAppService = require('../../src/services/externalAppService');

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
    'GET /progress': () => [200, {
      lifecycle: 'ACTIVE', status: 'IN_PROGRESS', completed: false, overall_progress: 25,
      completed_lessons: 1, total_lessons: 4,
      modules: MODULES.map((m) => ({
        id: m.id, key: m.key, title: m.title, status: moduleStatus[m.key] || 'NOT_STARTED',
        progress_percent: moduleStatus[m.key] === 'COMPLETED' ? 100 : 0,
        completed_chapters: moduleStatus[m.key] === 'COMPLETED' ? 1 : 0, total_chapters: 1,
      })),
    }],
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

const assign = (moduleKeys, extra = {}) => taskService.createCustomTask({
  menteeId: mentee.id, title: 'Solve the Real Problem', type: 'course', difficulty: 'medium',
  course: { courseId: COURSE.course_id, ...(moduleKeys ? { moduleKeys } : {}) },
  ...extra,
}, mentor.id);
const rowOf = (task) => models.CourseEnrollment.findOne({ where: { assignedTaskId: task.id } });

describe('a course given out in parts', () => {
  it('stores the part\'s modules in course order, and the second part shares the seat', async () => {
    const week5 = await assign(['root-causes', 'why-things-happen']);
    const week6 = await assign(['detective']);

    expect(callsTo('POST /enrollments')).toHaveLength(1);
    expect((await rowOf(week5)).moduleScope).toEqual([
      { key: 'why-things-happen', title: '01 Why things happen' },
      { key: 'root-causes', title: '04 Finding root causes' },
    ]);
    const shared = await rowOf(week6);
    expect(shared.moduleScope).toEqual([{ key: 'detective', title: '05 Solve it like a detective' }]);
    expect(shared.learnerEmail).toBe('ada@test.com');
    expect(week6.id).not.toBe(week5.id);
  });

  it('completes a part when its modules are done, and not before', async () => {
    const week5 = await assign(['why-things-happen', 'root-causes']);
    const week6 = await assign(['detective']);

    moduleStatus = { 'why-things-happen': 'COMPLETED' };
    await courseService.sync(await rowOf(week5));
    expect((await models.AssignedTask.findByPk(week5.id)).status).not.toBe('completed');

    moduleStatus = { 'why-things-happen': 'COMPLETED', 'root-causes': 'COMPLETED' };
    await courseService.sync(await rowOf(week5));
    await courseService.sync(await rowOf(week6));
    expect((await models.AssignedTask.findByPk(week5.id)).status).toBe('completed');
    expect((await models.AssignedTask.findByPk(week6.id)).status).not.toBe('completed');
    expect((await rowOf(week5)).moduleProgress.map((m) => m.status)).toEqual(['COMPLETED', 'COMPLETED']);
  });

  it('refuses overlapping parts and mixing a part with the whole course', async () => {
    await assign(['why-things-happen']);
    await expect(assign(['why-things-happen', 'detective'])).rejects.toMatchObject({ code: 'COURSE_MODULE_ALREADY_ASSIGNED' });
    await expect(assign(null)).rejects.toMatchObject({ code: 'COURSE_ALREADY_ASSIGNED' });
    expect(callsTo('POST /enrollments')).toHaveLength(1);
  });

  it('removing one part keeps the seat for the others; the last part releases it', async () => {
    const week5 = await assign(['why-things-happen']);
    const week6 = await assign(['detective']);

    await taskService.cancelTask(week5.id, mentor.id, 'mentor');
    expect(callsTo('POST /enrollments/cancel')).toHaveLength(0);
    expect((await rowOf(week5)).lifecycle).toBe('CANCELLED');

    await taskService.cancelTask(week6.id, mentor.id, 'mentor');
    expect(callsTo('POST /enrollments/cancel')).toHaveLength(1);
    expect([...held.values()][0].lifecycle).toBe('CANCELLED');
  });

  it('refuses modules the course does not have, before anything is enrolled', async () => {
    await expect(assign(['not-a-module'])).rejects.toThrow(/no longer in this course/);
    expect(callsTo('POST /enrollments')).toHaveLength(0);
  });

  it('an Edorax without module lists still assigns the whole course, and refuses a part', async () => {
    delete edorax['GET /courses/:id/outline'];
    await expect(assign(['why-things-happen'])).rejects.toThrow(/assigned whole/);
    const task = await assign(null);
    expect((await rowOf(task)).moduleScope).toBeNull();
    expect(task.id).toBe(callsTo('POST /enrollments')[0].body.external_assignment_id);
  });
});

describe('a mentee who moved clans', () => {
  it('is shown to the new clan\'s mentor, given on purpose on the same seat, and the old task stays where it was', async () => {
    const old = await assign(null);
    expect(old.clanId).toBeTruthy();

    // Moved: removed from the old clan, a member of a new one with its own mentor.
    const newMentor = await seed.createMentor({ email: 'new-mentor@test.com' });
    const program = await models.Program.findOne();
    await models.ClanMembership.update({ status: 'removed' }, { where: { clanId: old.clanId, userId: mentee.id } });
    const moved = await seed.createClan({ programId: program.id, leadMentor: newMentor, mentees: [mentee], name: 'New clan' });

    const inNewClan = (force) => taskService.createCustomTask({
      menteeId: mentee.id, clanId: moved.id, title: 'Solve the Real Problem', type: 'course', difficulty: 'medium',
      course: { courseId: COURSE.course_id, ...(force ? { force: true } : {}) },
    }, newMentor.id);

    // The new mentor is told first: where it was assigned, and that it is on purpose.
    const standing = await courseService._standingOne(null, mentee.organizationId, COURSE.course_id, mentee.id, moved.id);
    expect(standing).toMatchObject({ state: 'assigned', where: 'previous_clan', clanName: 'Clan', canForce: true });
    await expect(inNewClan(false)).rejects.toMatchObject({ code: 'COURSE_ASSIGNED_IN_PREVIOUS_CLAN' });

    const again = await inNewClan(true);

    expect(again.clanId).toBe(moved.id);
    expect(callsTo('POST /enrollments')).toHaveLength(1); // the seat is shared, not taken twice
    expect((await models.AssignedTask.findByPk(old.id)).status).not.toBe('cancelled');
    expect((await rowOf(again)).learnerEmail).toBe('ada@test.com');
  });

  it('is asked about, not refused, when they are in both clans at once', async () => {
    const old = await assign(null);
    const otherMentor = await seed.createMentor({ email: 'other-mentor@test.com' });
    const program = await models.Program.findOne();
    const second = await seed.createClan({ programId: program.id, leadMentor: otherMentor, mentees: [], name: 'Second clan' });
    await models.ClanMembership.create({ clanId: second.id, userId: mentee.id, role: 'mentee', status: 'active' });
    const inSecond = (force) => taskService.createCustomTask({
      menteeId: mentee.id, clanId: second.id, title: 'Solve the Real Problem', type: 'course', difficulty: 'medium',
      course: { courseId: COURSE.course_id, ...(force ? { force: true } : {}) },
    }, otherMentor.id);

    await expect(inSecond(false)).rejects.toMatchObject({ code: 'COURSE_ASSIGNED_IN_PREVIOUS_CLAN' });
    const again = await inSecond(true);
    expect(again.clanId).toBe(second.id);
    expect(callsTo('POST /enrollments')).toHaveLength(1);
    expect((await models.AssignedTask.findByPk(old.id)).status).not.toBe('cancelled');
  });

  it('is still refused a second copy in the clan they are in', async () => {
    await assign(null);
    await expect(assign(null)).rejects.toMatchObject({ code: 'COURSE_ALREADY_ASSIGNED' });
  });
});

describe('optional work', () => {
  it('is shown and can be completed, but never moves the progress bar', async () => {
    const required = await taskService.createCustomTask({ menteeId: mentee.id, title: 'Core reading', type: 'reading', difficulty: 'medium' }, mentor.id);
    const optional = await taskService.createCustomTask({ menteeId: mentee.id, title: 'Extra reading', type: 'reading', difficulty: 'medium', isOptional: true }, mentor.id);
    expect(optional.isOptional).toBe(true);
    expect(required.isOptional).toBe(false);
    expect(required.enrollmentId).toBeTruthy();

    await models.AssignedTask.update({ status: 'completed', completedAt: new Date() }, { where: { id: optional.id } });
    await taskService.updateEnrollmentTaskStats(required.enrollmentId);
    let enrollment = await models.Enrollment.findByPk(required.enrollmentId);
    expect(enrollment.tasksTotal).toBe(1);
    expect(enrollment.tasksCompleted).toBe(0);
    expect(Number(enrollment.overallProgressPercentage)).toBe(0);

    await models.AssignedTask.update({ status: 'completed', completedAt: new Date() }, { where: { id: required.id } });
    await taskService.updateEnrollmentTaskStats(required.enrollmentId);
    enrollment = await models.Enrollment.findByPk(required.enrollmentId);
    expect(Number(enrollment.overallProgressPercentage)).toBe(100);
  });
});
