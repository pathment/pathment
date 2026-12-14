'use strict';

/**
 * The service side of a conversation's clan context: one membership query, the
 * viewer's programme scope applied, and the result on the thread the client
 * opens. Models are mocked so the wiring is pinned without a database; the
 * real-database cases are in conversation-context.test.js.
 */

const { Op } = require('sequelize');

let mockContext = {};

const mockModels = {
  User: { findByPk: jest.fn() },
  ConversationParticipant: { findOne: jest.fn() },
  Conversation: { findByPk: jest.fn() },
  Message: {},
  ClanMembership: { findAll: jest.fn() },
  Clan: {},
  Program: {},
};

jest.mock('../../src/db', () => ({ models: mockModels, sequelize: {} }));
jest.mock('../../src/utils/auditContext', () => ({ getRequestContext: () => mockContext }));
jest.mock('../../src/services/authzService', () => ({ programScopeFor: jest.fn() }));
jest.mock('../../src/services/schedulingService', () => ({}));

const authzService = require('../../src/services/authzService');
const messagingService = require('../../src/services/messagingService');

const row = (plain) => ({ get: () => plain });
const programme = (name) => ({ id: `p-${name}`, name });
const clan = (id, programName, extra = {}) => ({
  id, name: id, kind: 'cohort', status: 'active', frozenAt: null, programId: `p-${programName}`, program: programme(programName), ...extra,
});

const conversationWith = (counterpartId) => ({
  toJSON: () => ({
    id: 'conv-1',
    type: 'direct',
    participants: [
      { userId: 'viewer', user: { id: 'viewer' } },
      { userId: counterpartId, user: { id: counterpartId, firstName: 'Sara', lastName: 'Khan', role: 'mentee' } },
    ],
    lastMessage: null,
  }),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockContext = { organizationId: 'org', portalRole: 'admin' };
  mockModels.ConversationParticipant.findOne.mockResolvedValue({ id: 'part' });
  mockModels.Conversation.findByPk.mockResolvedValue(conversationWith('sara'));
  mockModels.User.findByPk.mockResolvedValue({ id: 'viewer', role: 'mentor', capabilities: [] });
});

it('asks for the viewer\'s and the counterpart\'s memberships in one query, with clan and programme', async () => {
  authzService.programScopeFor.mockResolvedValue({ unrestricted: true, programIds: null, clanIds: null });
  mockModels.ClanMembership.findAll.mockResolvedValue([]);

  await messagingService.getConversationByIdForUser('conv-1', 'viewer');

  expect(mockModels.ClanMembership.findAll).toHaveBeenCalledTimes(1);
  const query = mockModels.ClanMembership.findAll.mock.calls[0][0];
  expect(query.where.userId[Op.in]).toEqual(['viewer', 'sara']);
  expect(query.include[0].as).toBe('clan');
  expect(query.include[0].include[0].as).toBe('program');
  // The hat the request came in with decides the scope.
  expect(authzService.programScopeFor).toHaveBeenCalledWith(expect.objectContaining({ id: 'viewer' }), 'admin');
});

it('gives a programme-scoped admin only the clans of their programmes', async () => {
  authzService.programScopeFor.mockResolvedValue({ unrestricted: false, programIds: ['p-Full Stack'], clanIds: ['Alpha'] });
  mockModels.ClanMembership.findAll.mockResolvedValue([
    row({ userId: 'sara', clanId: 'Alpha', role: 'mentee', status: 'active', clan: clan('Alpha', 'Full Stack') }),
    row({ userId: 'sara', clanId: 'Q1', role: 'mentee', status: 'active', clan: clan('Q1', 'Qantara') }),
  ]);

  const conversation = await messagingService.getConversationByIdForUser('conv-1', 'viewer');

  expect(conversation.context).toMatchObject({ state: 'clan', clan: { name: 'Alpha', programName: 'Full Stack' } });
  expect(conversation.context.others).toEqual([]);
});

it('tells a programme-scoped admin "none in your programmes", never which ones', async () => {
  authzService.programScopeFor.mockResolvedValue({ unrestricted: false, programIds: ['p-Full Stack'], clanIds: ['Alpha'] });
  mockModels.ClanMembership.findAll.mockResolvedValue([
    row({ userId: 'sara', clanId: 'Q1', role: 'mentee', status: 'active', clan: clan('Q1', 'Qantara') }),
  ]);

  const conversation = await messagingService.getConversationByIdForUser('conv-1', 'viewer');

  expect(conversation.context).toMatchObject({ state: 'none', scope: 'programs' });
  expect(JSON.stringify(conversation.context)).not.toContain('Qantara');
});

it('keeps a mentee viewer to the clans they share', async () => {
  mockContext.portalRole = 'mentee';
  authzService.programScopeFor.mockResolvedValue({ unrestricted: false, programIds: ['p-Full Stack'], clanIds: ['Owls'] });
  mockModels.ClanMembership.findAll.mockResolvedValue([
    row({ userId: 'viewer', clanId: 'Owls', role: 'mentee', status: 'active', clan: clan('Owls', 'Full Stack', { kind: 'standing' }) }),
    row({ userId: 'sara', clanId: 'Owls', role: 'lead_mentor', status: 'active', clan: clan('Owls', 'Full Stack', { kind: 'standing' }) }),
    row({ userId: 'sara', clanId: 'Alpha', role: 'mentee', status: 'active', clan: clan('Alpha', 'Full Stack') }),
  ]);

  const conversation = await messagingService.getConversationByIdForUser('conv-1', 'viewer');

  expect(conversation.context.clan).toMatchObject({ name: 'Owls', role: 'lead_mentor' });
  expect(conversation.context.others).toEqual([]);
});

it('has no context for a group or system conversation', async () => {
  mockModels.Conversation.findByPk.mockResolvedValue({
    toJSON: () => ({ ...conversationWith('sara').toJSON(), type: 'system' }),
  });

  const conversation = await messagingService.getConversationByIdForUser('conv-1', 'viewer');

  expect(conversation.context).toBeNull();
  expect(mockModels.ClanMembership.findAll).not.toHaveBeenCalled();
});
