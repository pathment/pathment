'use strict';

/**
 * A program admin runs Recognition for THEIR programmes: co-mentor
 * nominations and top performers. They see and decide those of the
 * programmes they hold, and nothing of anybody else's.
 *
 * Before, co-mentor nominations needed `user.manage` at org scope (so a
 * program admin got a 403), and top performers let any admin-tier role read
 * and decide every programme's awards. The screens were hidden in the
 * sidebar, which hid the leak too.
 */

const { models } = require('../../src/db');
const authzService = require('../../src/services/authzService');
const promotionService = require('../../src/services/promotionService');
const nominationService = require('../../src/services/performanceNominationService');
const clanService = require('../../src/services/clanService');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const { PERMISSIONS: P } = require('../../src/config/permissions');
const { cleanDb, createMentor, createMentee, createAdmin, createProgram } = require('../helpers/seed');

let orgAdmin, scoped, lead, mineMentee, theirMentee, mine, theirs, myClan, theirClan;

beforeEach(async () => {
  await cleanDb();
  orgAdmin = await createAdmin({ email: 'org@test.com' });
  scoped = await createMentor({ email: 'scoped@test.com' });
  lead = await createMentor({ email: 'lead@test.com' });
  mineMentee = await createMentee({ email: 'mine@test.com' });
  theirMentee = await createMentee({ email: 'theirs@test.com' });

  mine = await createProgram({ createdBy: orgAdmin.id, name: 'Qantara' });
  theirs = await createProgram({ createdBy: orgAdmin.id, name: 'Full Stack' });
  myClan = await models.Clan.create({ programId: mine.id, name: 'Mine', leadMentorId: lead.id, createdBy: orgAdmin.id });
  theirClan = await models.Clan.create({ programId: theirs.id, name: 'Theirs', leadMentorId: lead.id, createdBy: orgAdmin.id });
  await clanService.addMember(myClan.id, { userId: lead.id, role: 'lead_mentor' });
  await clanService.addMember(theirClan.id, { userId: lead.id, role: 'lead_mentor' });
  await clanService.addMember(myClan.id, { userId: mineMentee.id, role: 'mentee' });
  await clanService.addMember(theirClan.id, { userId: theirMentee.id, role: 'mentee' });

  await models.RoleAssignment.create({ userId: scoped.id, role: 'program_admin', scopeType: 'program', scopeId: mine.id });
});

const as = (user, portalRole, fn) => runWithRequestContext(
  { organizationId: myClan.organizationId, userId: user.id, portalRole }, fn,
);

describe('which programmes', () => {
  it('answers per permission: their programme for a program admin, everywhere for an org admin', async () => {
    await expect(authzService.programsWhereCan(scoped, P.MENTEE_MANAGE)).resolves.toEqual([mine.id]);
    await expect(authzService.programsWhereCan(orgAdmin, P.MENTEE_MANAGE)).resolves.toBeNull();
    // A lead mentor's clan-scoped grant is not a programme.
    await expect(authzService.programsWhereCan(lead, P.MENTEE_MANAGE)).resolves.toEqual([]);
    await expect(authzService.canAtMinScope(scoped, P.MENTEE_MANAGE, 'program')).resolves.toBe(true);
  });
});

describe('co-mentor nominations', () => {
  let minePick, theirPick;
  beforeEach(async () => {
    minePick = await models.PromotionCandidate.create({ menteeId: mineMentee.id, nominatedBy: lead.id, stage: 'approved', targetClanId: myClan.id });
    theirPick = await models.PromotionCandidate.create({ menteeId: theirMentee.id, nominatedBy: lead.id, stage: 'approved', targetClanId: theirClan.id });
  });

  it('lists only the nominations of their programme', () => as(scoped, 'admin', async () => {
    const rows = await promotionService.list({ actorId: scoped.id, user: scoped, isAdmin: true });
    expect(rows.map((r) => r.id)).toEqual([minePick.id]);
  }));

  it('still lists everything for an org admin', () => as(orgAdmin, 'admin', async () => {
    const rows = await promotionService.list({ actorId: orgAdmin.id, user: orgAdmin, isAdmin: true });
    expect(rows.map((r) => r.id).sort()).toEqual([minePick.id, theirPick.id].sort());
  }));

  it('promotes in their programme, and refuses another programme or its clans', () => as(scoped, 'admin', async () => {
    await promotionService.promote(minePick.id, {}, scoped);
    expect((await minePick.reload()).stage).toBe('promoted');

    await expect(promotionService.promote(theirPick.id, {}, scoped)).rejects.toThrow(/programme you do not run/);
    await expect(promotionService.decline(theirPick.id, {}, scoped)).rejects.toThrow(/programme you do not run/);
    expect((await theirPick.reload()).stage).toBe('approved');
  }));

  it('will not seat a co-mentor in a clan of another programme', () => as(scoped, 'admin', async () => {
    await expect(promotionService.promote(minePick.id, { clanId: theirClan.id }, scoped))
      .rejects.toThrow(/clan belongs to a programme you do not run/);
  }));

  it('stops a mentor moving a nomination that is not theirs', async () => {
    const stranger = await createMentor({ email: 'stranger@test.com' });
    await as(stranger, 'mentor', async () => {
      await expect(promotionService.advance(minePick.id, { stage: 'rejected' }, stranger)).rejects.toThrow(/not found/i);
    });
    expect((await minePick.reload()).stage).toBe('approved');
  });
});

describe('top performers', () => {
  let mineAward, theirAward;
  beforeEach(async () => {
    const base = { nominatedBy: lead.id, level: 'clan', reasoning: 'Consistently strong', status: 'nominated' };
    mineAward = await models.PerformanceNomination.create({ ...base, menteeId: mineMentee.id, programId: mine.id, clanId: myClan.id });
    theirAward = await models.PerformanceNomination.create({ ...base, menteeId: theirMentee.id, programId: theirs.id, clanId: theirClan.id });
  });

  it('lists only their programme, even when asked for another', () => as(scoped, 'admin', async () => {
    expect((await nominationService.list({ user: scoped })).map((n) => n.id)).toEqual([mineAward.id]);
    expect(await nominationService.list({ user: scoped, programId: theirs.id })).toEqual([]);
  }));

  it('decides in their programme and is refused in another', () => as(scoped, 'admin', async () => {
    const out = await nominationService.decide(mineAward.id, { status: 'shortlisted' }, scoped);
    expect(out.status).toBe('shortlisted');
    await expect(nominationService.decide(theirAward.id, { status: 'awarded' }, scoped)).rejects.toThrow(/programme you do not run/);
  }));

  it('refuses another programme\'s ranking', () => as(scoped, 'admin', async () => {
    await expect(nominationService.ranking({ user: scoped, programId: theirs.id })).rejects.toThrow(/outside your programmes/);
  }));

  it('keeps an org admin deciding anywhere', () => as(orgAdmin, 'admin', async () => {
    const out = await nominationService.decide(theirAward.id, { status: 'awarded' }, orgAdmin);
    expect(out.status).toBe('awarded');
  }));
});
