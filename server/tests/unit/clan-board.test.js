'use strict';

/**
 * The clan card every placement screen shows, built from a clan and its roster.
 * The database is mocked: these pin the arithmetic and the reading of who a
 * clan is for, not the queries.
 */

const roster = [];
jest.mock('../../src/db', () => ({
  models: {
    ClanMembership: { findAll: jest.fn(async () => roster) },
    Program: { findAll: jest.fn(async () => [{ id: 'p1', name: 'Fellowship', status: 'published', closedAt: null }]) },
  },
  sequelize: { query: jest.fn(async () => [{ clan_id: 'c1', weeks: '3', last_review: '2026-12-01' }]), QueryTypes: { SELECT: 'SELECT' } },
}));

const { board } = require('../../src/services/clanBoard');

const seat = (clanId, role, status, gender, id = Math.random().toString(36).slice(2)) => ({
  clanId, role, status, userId: id, user: { id, firstName: 'A', lastName: id, gender },
});

beforeEach(() => { roster.length = 0; });

test('counts attending and paused mentees, seats left, and review activity', async () => {
  roster.push(
    seat('c1', 'lead_mentor', 'active', 'female', 'lead'),
    seat('c1', 'co_mentor', 'active', 'male'),
    seat('c1', 'mentee', 'active', 'female'),
    seat('c1', 'mentee', 'active', 'Female'),
    seat('c1', 'mentee', 'paused', 'F'),
    seat('c1', 'mentee', 'active', null),
  );
  const [card] = await board([{ id: 'c1', name: 'Crispy', programId: 'p1', maxMentees: 5, levels: ['l1'], tags: [] }]);
  expect(card).toMatchObject({
    active: 3, paused: 1, seated: 4, cap: 5, room: 1, full: false,
    genders: { female: 3, male: 0, unknown: 1 },
    audience: 'female', audienceSource: 'mentees',
    lead: { id: 'lead', gender: 'female' }, hasLead: true, coMentorCount: 1,
    programName: 'Fellowship', reviewWeeks: 3, activity: 'regular', levels: ['l1'], problem: null,
  });
});

test('an admin\'s tag decides who it is for; the clan\'s own lead column is the fallback', async () => {
  const [card] = await board([{
    id: 'c2', name: 'Brothers', programId: 'p1', maxMentees: null, tags: ['Boys'],
    leadMentor: { id: 'x', firstName: 'Old', lastName: 'Lead', gender: 'male' },
  }]);
  expect(card).toMatchObject({ audience: 'male', audienceSource: 'set', cap: null, room: null, full: false, lead: { id: 'x' } });
});

test('the flow\'s problem rides on the card', async () => {
  const [card] = await board([{ id: 'c3', name: 'Nobody', programId: 'p1', maxMentees: 2 }], {
    problemOf: (c, facts) => (facts.hasLead ? null : 'No lead mentor'),
  });
  expect(card).toMatchObject({ hasLead: false, problem: 'No lead mentor', activity: 'none' });
});
