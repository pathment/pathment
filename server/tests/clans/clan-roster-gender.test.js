'use strict';

/**
 * The clan roster carries each member's gender — for the admin drawer's
 * Girls / Boys / Not stated filter — only to somebody who can change the
 * clan's members. GET /clans/:id is open to any signed-in user, and a mentee
 * reading their clan does not get their clanmates' gender.
 */

const { models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const { cleanDb, createAdmin, createMentor, createMentee, createProgram } = require('../helpers/seed');

let admin, lead, girl, boy, unstated, clan;

beforeEach(async () => {
  await cleanDb();
  admin = await createAdmin({ email: 'roster-admin@test.com' });
  lead = await createMentor({ email: 'roster-lead@test.com' });
  girl = await createMentee({ email: 'roster-girl@test.com' });
  boy = await createMentee({ email: 'roster-boy@test.com' });
  unstated = await createMentee({ email: 'roster-unstated@test.com' });
  await girl.update({ gender: 'Female' });
  await boy.update({ gender: 'm' });
  const program = await createProgram({ createdBy: admin.id, name: 'Roster' });
  clan = await models.Clan.create({ programId: program.id, name: 'Mixed', kind: 'standing', leadMentorId: lead.id, createdBy: admin.id });
  await clanService.addMember(clan.id, { userId: lead.id, role: 'lead_mentor' });
  for (const m of [girl, boy, unstated]) {
    // eslint-disable-next-line no-await-in-loop
    await clanService.addMember(clan.id, { userId: m.id, role: 'mentee' });
  }
});

const as = (user, fn) => runWithRequestContext({ organizationId: clan.organizationId, userId: user.id }, fn);
const genders = (c) => Object.fromEntries(c.memberships.map((m) => [m.userId, m.gender]));

it('gives an admin each member\'s gender, normalised', async () => {
  const c = await as(admin, () => clanService.getClanById(clan.id, admin));
  expect(genders(c)).toMatchObject({ [girl.id]: 'female', [boy.id]: 'male', [unstated.id]: null });
});

it('gives a mentee of the clan nobody\'s gender', async () => {
  const c = await as(girl, () => clanService.getClanById(clan.id, girl));
  expect(c.memberships.length).toBeGreaterThan(0);
  for (const m of c.memberships) expect(m).not.toHaveProperty('gender');
});

it('gives nobody gender when no viewer is named', async () => {
  const c = await as(admin, () => clanService.getClanById(clan.id));
  for (const m of c.memberships) expect(m).not.toHaveProperty('gender');
});
