'use strict';

/**
 * Wherever a screen is given a program's name it must be given its picture
 * too, under one of two names: `program.pictureUrl` when the program is an
 * object, `programPictureUrl` when only the name was flattened out.
 *
 * Runs the real services over stand-in models that answer with ONLY the
 * columns asked for, so a query that forgets the column fails here.
 */

const PIC = 'https://res.cloudinary.com/demo/image/upload/v1/pathment/program-pictures/p.jpg';
const PROGRAM = {
  id: 'p1', name: 'Frontend', pictureUrl: PIC, status: 'published', visibility: 'public',
  description: 'd', type: 'training', closedAt: null, createdAt: new Date(), enrollments: [],
};
const mockPick = (attributes) => {
  const row = attributes ? Object.fromEntries(attributes.map((a) => [a, PROGRAM[a]])) : { ...PROGRAM };
  return { ...row, toJSON: () => row };
};
/** The program an `include` in this query would have produced. */
const mockIncluded = (options) => {
  const find = (list) => {
    for (const i of list || []) {
      if (i.as === 'program') return mockPick(i.attributes);
      const deeper = find(i.include);
      if (deeper) return deeper;
    }
    return null;
  };
  return find(options.include);
};

jest.mock('../../src/db', () => {
  const none = async () => [];
  const nobody = async () => null;
  const table = () => ({ findAll: jest.fn(none), findOne: jest.fn(nobody), findByPk: jest.fn(nobody), count: jest.fn(async () => 0) });
  const models = new Proxy({}, { get: (t, name) => (name in t ? t[name] : (t[name] = table())) });
  return { models, sequelize: { query: jest.fn(async () => []), fn: () => ({}), col: () => ({}), literal: () => ({}), where: () => ({}), transaction: jest.fn() } };
});

const { models } = require('../../src/db');

beforeEach(() => {
  models.Program.findAll.mockImplementation(async (o) => [mockPick(o.attributes)]);
  models.Program.findByPk.mockImplementation(async (_id, o) => mockPick(o && o.attributes));
  models.Program.findOne.mockImplementation(async (o) => mockPick(o.attributes));
});

test('invitation sign-up', async () => {
  const auth = require('../../src/services/authService');
  jest.spyOn(auth, 'getActiveInviteByToken').mockResolvedValue({ id: 'i', email: 'a@b.c', programId: 'p1', metadata: {} });
  const details = await auth.getRegistrationInviteDetails('t');
  expect(details.program).toEqual({ id: 'p1', name: 'Frontend', pictureUrl: PIC });
});

test('public program list and page', async () => {
  const intake = require('../../src/services/publicIntakeService');
  expect((await intake.listPublicPrograms())[0].pictureUrl).toBe(PIC);
  expect((await intake.getPublicProgram('p1')).pictureUrl).toBe(PIC);
});

test('apply form', async () => {
  const intake = require('../../src/services/publicIntakeService');
  const cohorts = require('../../src/services/cohortIntakeService');
  models.Cohort.findOne.mockImplementation(async (o) => ({
    id: 'c', name: 'Batch', publicSlug: 's', publicEnabled: true, status: 'open', program: mockIncluded(o),
  }));
  expect(cohorts).toBeDefined();
  expect((await intake.getCohortApplyInfo('s')).program.pictureUrl).toBe(PIC);
});

test('intake list', async () => {
  const cohorts = require('../../src/services/cohortIntakeService');
  models.Cohort.findAll.mockImplementation(async (o) => {
    const row = { id: 'c', program: mockIncluded(o) };
    return [{ ...row, toJSON: () => row }];
  });
  expect((await cohorts.listCohorts({}))[0].program.pictureUrl).toBe(PIC);
});

test('mentor programs list', async () => {
  const clans = require('../../src/services/clanService');
  models.ClanMembership.findAll.mockImplementation(async (o) => [{
    role: 'lead_mentor', clan: { id: 'k', name: 'K', memberships: [], program: mockIncluded(o) },
  }]);
  expect((await clans.getMentorPrograms('u'))[0].pictureUrl).toBe(PIC);
  expect((await clans.getMentorProgramDetail('u', 'p1')).program.pictureUrl).toBe(PIC);
});

test('mentee "My clan"', async () => {
  const requests = require('../../src/services/clanRequestsService');
  const destinations = require('../../src/services/clanDestinationService');
  jest.spyOn(destinations, 'list').mockResolvedValue([]);
  jest.spyOn(requests, 'myClanChangeRequests').mockResolvedValue([]);
  models.ClanMembership.findAll.mockImplementation(async (o) => [{
    clanId: 'k', status: 'active', clan: { id: 'k', name: 'K', kind: 'cohort', programId: 'p1', program: mockIncluded(o) },
  }]);
  const { clans } = await requests.myClanChangeOptions('u');
  expect(clans[0]).toMatchObject({ programName: 'Frontend', programPictureUrl: PIC });
});

test('the clan line on a conversation', () => {
  const context = require('../../src/services/conversationContext');
  const build = (program) => JSON.stringify([...context.buildConversationContexts({
    viewerId: 'me', counterpartIds: ['m'], scope: { unrestricted: true }, viewerIsAdmin: true,
    memberships: [{ userId: 'm', clanId: 'k', role: 'mentee', status: 'active', clan: { id: 'k', name: 'K', program } }],
  }).entries()]);
  expect(build({ name: 'Frontend', pictureUrl: PIC })).toContain(`"programPictureUrl":"${PIC}"`);
  // Unset is sent as null, not left out.
  expect(build({ name: 'Frontend' })).toContain('"programPictureUrl":null');
});

test('admin overview', async () => {
  const admin = require('../../src/services/adminService');
  const stats = await admin.getDashboardStats();
  expect(JSON.stringify(stats)).toContain(PIC);
});
