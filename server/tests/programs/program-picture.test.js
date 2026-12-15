'use strict';

/**
 * A program's picture: who may change it, what may be uploaded, and what must
 * not happen as a side effect.
 *
 * The rule, as asked for: workspace admins, and the program admin of THAT
 * program. Nobody else. In particular not the mentor who created the program,
 * who may edit its other details, and not its lead or co-mentors.
 *
 * Runs the real route, controller, service and authzService. Only the models
 * and the file store are stand-ins, so the permission answers are the real ones.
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
      MenteeProfile: { findOne: async () => null },
      CrossClanAssignment: { findAll: none },
      ClanMemberPermission: { findAll: none },
      CustomRole: { findAll: async () => mockState.customRoles },
      AuditLog: { create: jest.fn(), rawAttributes: { organizationId: {} } },
    },
  };
});
jest.mock('../../src/utils/cloudinaryUpload', () => ({
  uploadToCloudinary: jest.fn(),
  deleteFromCloudinary: jest.fn(),
  extractPublicId: jest.requireActual('../../src/utils/cloudinaryUpload').extractPublicId,
}));
jest.mock('../../src/middlewares/auth', () => {
  const { AuthenticationError } = require('../../src/utils/errors/errorTypes');
  const attach = (req) => {
    const id = req.get('x-test-user');
    if (id) { req.user = { id, role: 'mentor' }; req.loadWorkspaceRole = async () => 'mentor'; }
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
const { uploadToCloudinary, deleteFromCloudinary } = require('../../src/utils/cloudinaryUpload');
const orchestrator = require('../../src/services/notificationOrchestrator');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const authz = require('../../src/services/authzService');
const { errorHandler } = require('../../src/middlewares/errorHandler');
const { png, jpeg } = require('../helpers/images');

const OLD = 'https://res.cloudinary.com/demo/image/upload/v1/pathment/program-pictures/old.jpg';
const NEW = 'https://res.cloudinary.com/demo/image/upload/v2/pathment/program-pictures/new.jpg';

const app = express();
app.use((req, _res, next) => runWithRequestContext({ organizationId: ORG }, next));
app.use(express.json());
app.use('/api/programs', require('../../src/routes/programs'));
app.use(errorHandler);

const programs = {};
const put = (user, id = MINE, body = png(512, 512), opts = { filename: 'p.png', contentType: 'image/png' }) => {
  const r = request(app).post(`/api/programs/${id}/picture`);
  if (user) r.set('x-test-user', user);
  return body ? r.attach('file', body, opts) : r;
};
const remove = (user, id = MINE) => request(app).delete(`/api/programs/${id}/picture`).set('x-test-user', user);

beforeEach(() => {
  jest.clearAllMocks();
  authz.invalidateCustomRoles();
  for (const id of [MINE, OTHER]) {
    const row = {
      id, organizationId: ORG, name: 'Frontend', status: 'published', visibility: 'private',
      createdBy: 'creator-mentor', pictureUrl: null,
      update: jest.fn(async (v) => Object.assign(row, v)),
    };
    programs[id] = row;
  }
  models.Program.findByPk.mockImplementation(async (id) => programs[id] || null);
  mockState.customRoles = [];
  mockState.orgMembers = [
    { userId: 'ws-owner', organizationId: ORG, role: 'owner' },
    { userId: 'ws-admin', organizationId: ORG, role: 'admin' },
    ...['prog-admin', 'creator-mentor', 'lead', 'co', 'mentee', 'plain', 'analyst'].map((userId) => ({ userId, organizationId: ORG, role: 'member' })),
    { userId: 'elsewhere-admin', organizationId: 'org-b', role: 'owner' },
  ];
  mockState.memberships = [
    { userId: 'lead', clanId: CLAN, role: 'lead_mentor' },
    { userId: 'co', clanId: CLAN, role: 'co_mentor' },
    { userId: 'mentee', clanId: CLAN, role: 'mentee' },
  ];
  mockState.roles = [
    { userId: 'prog-admin', role: 'program_admin', scopeType: 'program', scopeId: MINE },
    { userId: 'analyst', role: 'analyst', scopeType: 'org', scopeId: null },
  ];
  uploadToCloudinary.mockResolvedValue({ secure_url: NEW });
  deleteFromCloudinary.mockResolvedValue({ result: 'ok' });
});

describe('who may change it', () => {
  test.each(['ws-owner', 'ws-admin', 'prog-admin'])('%s can add a picture', async (user) => {
    const res = await put(user);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ pictureUrl: NEW });
    expect(programs[MINE].pictureUrl).toBe(NEW);
  });

  test.each(['creator-mentor', 'lead', 'co', 'mentee', 'plain', 'analyst', 'elsewhere-admin'])(
    '%s cannot add or remove one, and nothing reaches storage', async (user) => {
      programs[MINE].pictureUrl = OLD;
      const added = await put(user);
      const removed = await remove(user);
      for (const res of [added, removed]) {
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('FORBIDDEN');
      }
      expect(uploadToCloudinary).not.toHaveBeenCalled();
      expect(deleteFromCloudinary).not.toHaveBeenCalled();
      expect(programs[MINE].pictureUrl).toBe(OLD);
    },
  );

  test('a program admin is refused on a program they were not given', async () => {
    expect((await put('prog-admin', OTHER)).status).toBe(403);
    expect((await remove('prog-admin', OTHER)).status).toBe(403);
    expect(programs[OTHER].update).not.toHaveBeenCalled();
  });

  test('a clan-scoped grant that holds the permission still does not count', async () => {
    mockState.roles.push({ userId: 'plain', role: 'program_admin', scopeType: 'clan', scopeId: CLAN });
    expect((await put('plain')).status).toBe(403);
  });

  test('signed out is refused', async () => {
    expect((await put(null)).status).toBe(401);
  });

  test('a program outside this workspace is not found', async () => {
    const res = await put('ws-admin', '99999999-9999-4999-8999-999999999999');
    expect(res.status).toBe(404);
    expect(uploadToCloudinary).not.toHaveBeenCalled();
  });

  test('permission is checked before the file is judged', async () => {
    expect((await put('creator-mentor', MINE, Buffer.from('junk'), { filename: 'x.txt', contentType: 'text/plain' })).status).toBe(403);
  });
});

describe('what may be uploaded', () => {
  test.each([
    ['a JPG', jpeg(256, 256), { filename: 'a.jpg', contentType: 'image/jpeg' }],
    ['a PNG at the smallest size', png(256, 256), { filename: 'a.png', contentType: 'image/png' }],
  ])('accepts %s', async (_l, body, opts) => {
    expect((await put('ws-admin', MINE, body, opts)).status).toBe(200);
  });

  const padded = (extra) => Buffer.concat([png(512, 512), Buffer.alloc(extra)]);
  test('accepts exactly 5 MB', async () => {
    expect((await put('ws-admin', MINE, padded(5 * 1024 * 1024 - 33))).status).toBe(200);
  });

  test.each([
    ['nothing', null, null, /Choose a PNG or JPG image/],
    ['a GIF', Buffer.from('GIF89a'), { filename: 'a.gif', contentType: 'image/gif' }, /Choose a PNG or JPG image/],
    ['an SVG', Buffer.from('<svg/>'), { filename: 'a.svg', contentType: 'image/svg+xml' }, /Choose a PNG or JPG image/],
    ['a web page renamed to .png', Buffer.from('<script>alert(1)</script>'), { filename: 'a.png', contentType: 'image/png' }, /Choose a PNG or JPG image/],
    ['a cut-off PNG', png(512, 512).subarray(0, 18), { filename: 'a.png', contentType: 'image/png' }, /Choose a PNG or JPG image/],
    ['a picture 255 px wide', png(255, 600), { filename: 'a.png', contentType: 'image/png' }, /too small/],
    ['a picture 255 px tall', jpeg(600, 255), { filename: 'a.jpg', contentType: 'image/jpeg' }, /too small/],
    ['one byte over 5 MB', padded(5 * 1024 * 1024 - 32), { filename: 'a.png', contentType: 'image/png' }, /over 5 MB/],
    ['far over 5 MB', padded(12 * 1024 * 1024), { filename: 'a.png', contentType: 'image/png' }, /over 5 MB/],
  ])('refuses %s', async (_l, body, opts, message) => {
    const res = await put('ws-admin', MINE, body, opts);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.message).toMatch(message);
    expect(uploadToCloudinary).not.toHaveBeenCalled();
    expect(programs[MINE].update).not.toHaveBeenCalled();
  });
});

describe('what happens around it', () => {
  test('replacing deletes the old file, once the new one is saved', async () => {
    programs[MINE].pictureUrl = OLD;
    await put('ws-admin');
    expect(deleteFromCloudinary).toHaveBeenCalledWith('pathment/program-pictures/old', 'image');
  });

  test('a failed upload keeps the current picture', async () => {
    programs[MINE].pictureUrl = OLD;
    uploadToCloudinary.mockRejectedValue(new Error('cloud secret detail'));
    const res = await put('ws-admin');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.message).toMatch(/Your current picture has not changed/);
    expect(JSON.stringify(res.body)).not.toMatch(/secret detail/);
    expect(programs[MINE].pictureUrl).toBe(OLD);
    expect(deleteFromCloudinary).not.toHaveBeenCalled();
  });

  test('a failed save removes the new file and keeps the old one', async () => {
    programs[MINE].pictureUrl = OLD;
    programs[MINE].update.mockRejectedValue(new Error('db down'));
    expect((await put('ws-admin')).status).toBeGreaterThanOrEqual(400);
    expect(deleteFromCloudinary).toHaveBeenCalledTimes(1);
    expect(deleteFromCloudinary).toHaveBeenCalledWith('pathment/program-pictures/new', 'image');
  });

  test('a storage clean-up failure does not fail the request', async () => {
    programs[MINE].pictureUrl = OLD;
    deleteFromCloudinary.mockRejectedValue(new Error('nope'));
    expect((await put('ws-admin')).status).toBe(200);
  });

  test('removing clears it, and removing nothing is fine', async () => {
    programs[MINE].pictureUrl = OLD;
    const res = await remove('prog-admin');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ pictureUrl: null });
    expect(programs[MINE].pictureUrl).toBeNull();
    expect((await remove('prog-admin')).status).toBe(200);
    expect(deleteFromCloudinary).toHaveBeenCalledTimes(1);
  });

  test('members are not notified, and the change is on the audit log', async () => {
    await put('prog-admin');
    expect(orchestrator.dispatch).not.toHaveBeenCalled();
    expect(models.AuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'prog-admin', action: 'PROGRAM_PICTURE_UPDATED', entityType: 'Program', entityId: MINE, organizationId: ORG,
    }));
  });
});

describe('no other way in', () => {
  const programService = require('../../src/services/programService');
  const organizationService = require('../../src/services/organizationService');
  const validation = require('../../src/validations/programValidation');

  test('create, update and clone bodies drop a picture address', () => {
    for (const name of ['createProgram', 'updateProgram', 'cloneProgram']) {
      const { value } = validation[name].validate({ name: 'Frontend', pictureUrl: NEW }, { stripUnknown: true, abortEarly: false });
      expect(value).not.toHaveProperty('pictureUrl');
    }
  });

  test('updateProgram itself ignores one', async () => {
    programs[MINE].status = 'draft';
    programs[MINE].toJSON = () => ({ ...programs[MINE] });
    await programService.updateProgram(MINE, { name: 'New name', pictureUrl: NEW }, 'creator-mentor', 'mentor');
    expect(programs[MINE].name).toBe('New name');
    expect(programs[MINE].pictureUrl).toBeNull();
  });

  test('a duplicated program starts without a picture', async () => {
    programs[MINE].pictureUrl = OLD;
    programs[MINE].toJSON = () => ({ id: MINE, name: 'Frontend', pictureUrl: OLD });
    jest.spyOn(organizationService, 'assertLimit').mockResolvedValue();
    models.Program.create = jest.fn(async (v) => ({ ...v, id: 'copy' }));
    await programService.cloneProgram(MINE, 'ws-admin', { pictureUrl: OLD });
    expect(models.Program.create.mock.calls[0][0].pictureUrl).toBeNull();
  });
});

describe('telling the screen whether to offer it', () => {
  const programService = require('../../src/services/programService');
  test.each([['ws-admin', true], ['prog-admin', true], ['creator-mentor', false], [null, false]])('%s → %s', async (user, expected) => {
    jest.spyOn(programService, 'getProgramById').mockResolvedValue({ id: MINE, pictureUrl: null });
    jest.spyOn(authz, 'adminProgramScope').mockResolvedValue(null);
    const r = request(app).get(`/api/programs/${MINE}`);
    if (user) r.set('x-test-user', user);
    const res = await r;
    expect(res.status).toBe(200);
    expect(res.body.data.program.canEditPicture).toBe(expected);
    expect(res.body.data.program.pictureUrl).toBeNull();
  });
});
