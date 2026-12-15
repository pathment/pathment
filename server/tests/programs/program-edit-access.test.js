'use strict';

/**
 * Who may save a program's Edit form: workspace admins, whoever created it, and
 * the admin of THAT program. Publishing it or changing who can see it goes
 * through the same endpoint but is not on the form, and stays with the first two.
 *
 * Runs the real route, controller, service and authzService over model stand-ins.
 */

const ORG = 'org-a';
const MINE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CLAN = '33333333-3333-4333-8333-333333333333';

const mockState = {};

jest.mock('../../src/db', () => {
  const none = async () => [];
  return {
    sequelize: { query: jest.fn(), transaction: jest.fn() },
    models: {
      Program: { findByPk: jest.fn() },
      Clan: { findAll: async () => [{ id: '33333333-3333-4333-8333-333333333333' }] },
      ClanMembership: { findAll: async ({ where }) => mockState.memberships.filter((m) => m.userId === where.userId) },
      RoleAssignment: { findAll: async ({ where }) => mockState.roles.filter((r) => r.userId === where.userId) },
      OrganizationMembership: { findOne: async ({ where }) => mockState.orgMembers.find((m) => m.userId === where.userId && m.organizationId === where.organizationId) || null },
      Organization: {},
      Enrollment: { findAll: none },
      MenteeProfile: { findOne: async () => null },
      CrossClanAssignment: { findAll: none },
      ClanMemberPermission: { findAll: none },
      CustomRole: { findAll: async () => mockState.customRoles },
      AuditLog: { create: jest.fn(), rawAttributes: { organizationId: {} } },
    },
  };
});
jest.mock('../../src/middlewares/auth', () => {
  const { AuthenticationError } = require('../../src/utils/errors/errorTypes');
  const attach = (req) => {
    const id = req.get('x-test-user');
    if (id) { req.user = { id, role: 'mentor' }; req.loadWorkspaceRole = async () => (id.startsWith('ws-') ? 'admin' : 'mentor'); }
    return Boolean(id);
  };
  return {
    authenticate: (req, _res, next) => next(attach(req) ? undefined : new AuthenticationError('Sign in')),
    optionalAuth: (req, _res, next) => { attach(req); next(); },
    authorize: () => (_req, _res, next) => next(),
  };
});

const express = require('express');
const request = require('supertest');
const { models } = require('../../src/db');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const authz = require('../../src/services/authzService');
const { errorHandler } = require('../../src/middlewares/errorHandler');

const app = express();
app.use((req, _res, next) => runWithRequestContext({ organizationId: ORG }, next));
app.use(express.json());
app.use('/api/programs', require('../../src/routes/programs'));
app.use(errorHandler);

const programs = {};
const save = (user, body, id = MINE) => request(app).put(`/api/programs/${id}`).set('x-test-user', user).send(body);

// What EditProgramDrawer sends.
const FORM = {
  name: 'Frontend 2027', description: 'A longer description', type: 'training', totalDurationWeeks: 10,
  estimatedHoursPerWeek: 6, maxEnrollments: null, tags: ['Web'], learningOutcomes: [], prerequisites: [], targetAudience: '',
};

beforeEach(() => {
  jest.clearAllMocks();
  authz.invalidateCustomRoles();
  for (const id of [MINE, OTHER]) {
    const row = {
      id, organizationId: ORG, name: 'Frontend', status: 'draft', visibility: 'private', createdBy: 'creator-mentor', pictureUrl: null,
      update: jest.fn(async (v) => Object.assign(row, v)),
      toJSON() { return { id: row.id, name: row.name, status: row.status }; },
    };
    programs[id] = row;
  }
  models.Program.findByPk.mockImplementation(async (id) => programs[id] || null);
  mockState.customRoles = [];
  mockState.orgMembers = [
    { userId: 'ws-admin', organizationId: ORG, role: 'admin' },
    ...['prog-admin', 'creator-mentor', 'lead', 'mentee', 'pool-op'].map((userId) => ({ userId, organizationId: ORG, role: 'member' })),
  ];
  mockState.memberships = [
    { userId: 'lead', clanId: CLAN, role: 'lead_mentor' },
    { userId: 'mentee', clanId: CLAN, role: 'mentee' },
  ];
  mockState.roles = [
    { userId: 'prog-admin', role: 'program_admin', scopeType: 'program', scopeId: MINE },
    { userId: 'pool-op', role: 'pool_operator', scopeType: 'program', scopeId: MINE },
  ];
});

test.each(['ws-admin', 'creator-mentor', 'prog-admin'])('%s can save the Edit form', async (user) => {
  const res = await save(user, FORM);
  expect(res.status).toBe(200);
  expect(programs[MINE].name).toBe('Frontend 2027');
});

test.each(['lead', 'mentee', 'pool-op'])('%s cannot', async (user) => {
  const res = await save(user, FORM);
  expect(res.status).toBe(403);
  expect(res.body.code).toBe('FORBIDDEN');
  expect(programs[MINE].update).not.toHaveBeenCalled();
});

test('a program admin cannot save a program they were not given', async () => {
  expect((await save('prog-admin', FORM, OTHER)).status).toBe(403);
  expect(programs[OTHER].update).not.toHaveBeenCalled();
});

test('a clan-scoped grant that holds the permission does not count', async () => {
  mockState.roles.push({ userId: 'lead', role: 'program_admin', scopeType: 'clan', scopeId: CLAN });
  expect((await save('lead', FORM)).status).toBe(403);
});

test.each([[{ status: 'published' }], [{ visibility: 'public' }], [{ ...FORM, status: 'archived' }]])(
  'a program admin cannot change status or visibility with it: %j', async (body) => {
    const res = await save('prog-admin', body);
    expect(res.status).toBe(403);
    expect(programs[MINE].update).not.toHaveBeenCalled();
  },
);

test('a workspace admin and the creator still can', async () => {
  expect((await save('ws-admin', { status: 'published' })).status).toBe(200);
  expect((await save('creator-mentor', { visibility: 'public' })).status).toBe(200);
});

test('a program admin can save a form that repeats the current status', async () => {
  expect((await save('prog-admin', { ...FORM, status: 'draft', visibility: 'private' })).status).toBe(200);
});
