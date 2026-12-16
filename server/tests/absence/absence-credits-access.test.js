'use strict';

/** Who can reach absence credits over HTTP: the right mentor, the right admin, the right workspace. */

const request = require('supertest');
const { randomUUID } = require('crypto');
const app = require('../../src/index');
const { models } = require('../../src/db');
const { runWithRequestContext } = require('../../src/utils/auditContext');
const seed = require('../helpers/seed');
const ledger = require('../../src/services/absenceCreditLedgerService');

let admin; let mentor; let stranger; let maya; let program; let clan; let charge;

const as = (user) => ({ Authorization: seed.authHeader(user) });
const entitle = (on) => models.OrganizationSubscription.update({ overrides: { features: { absenceCredits: on } } }, { where: {} });

beforeEach(async () => {
  await seed.cleanDb();
  admin = await seed.createAdmin();
  mentor = await seed.createMentor({ email: 'lead@test.com' });
  stranger = await seed.createMentor({ email: 'other@test.com' });
  maya = await seed.createMentee({ email: 'maya@test.com' });
  program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  clan = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya], name: 'Harbor' });
  await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: stranger, name: 'Atlas' });
  await entitle(true);
  await models.AbsenceCreditSetting.create({ clanId: clan.id, enabled: true, fineMinor: 50000, currency: 'PKR', freeCredits: 0, startedOn: '2026-10-05', activeSince: new Date('2026-10-05'), activeFromDate: '2026-10-05' });
  const session = await models.CohortReviewSession.create({ mentorId: mentor.id, clanId: clan.id, sessionDate: '2026-10-10', status: 'finished', finishedAt: new Date('2026-10-10T18:00:00Z') });
  await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: maya.id, attendance: 'absent', status: 'pending' });
  await ledger.tick(new Date('2026-10-12T18:00:00Z'));
  charge = await models.AbsenceCharge.findOne();
});

const settleBody = (over = {}) => ({ clanId: clan.id, chargeIds: [charge.id], expectedMinor: 50000, method: 'cash', requestKey: randomUUID(), ...over });

describe('mentor routes', () => {
  it('the clan’s mentor sees the people and collects', async () => {
    const list = await request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`).set(as(mentor));
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ access: { status: 'active' }, settings: { currency: 'PKR' }, currencyLocked: true });
    expect(list.body.data.people).toHaveLength(1);
    const paid = await request(app).post(`/api/mentor/absence-credits/people/${maya.id}/settle`).set(as(mentor)).send(settleBody());
    expect(paid.status).toBe(200);
    expect(paid.body.data.person.owed).toEqual({});
  });

  it('a mentor of another clan is refused everywhere', async () => {
    const calls = [
      request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`),
      request(app).get(`/api/mentor/absence-credits/people/${maya.id}?clanId=${clan.id}`),
      request(app).post(`/api/mentor/absence-credits/people/${maya.id}/settle`).send(settleBody()),
      request(app).post(`/api/mentor/absence-credits/people/${maya.id}/waive`).send({ clanId: clan.id, chargeIds: [charge.id], reason: 'x' }),
      request(app).get(`/api/mentor/absence-credits/earlier?clanId=${clan.id}&from=2026-10-01`),
      request(app).post('/api/mentor/absence-credits/earlier').send({ clanId: clan.id, from: '2026-10-01', expectedCount: 1, expectedMinor: 50000 }),
      request(app).post('/api/mentor/absence-credits/disable').send({ clanId: clan.id }),
      request(app).put('/api/mentor/absence-credits/settings').send({ clanId: clan.id, fineMinor: 100, currency: 'PKR', freeCredits: 4 }),
    ];
    for (const call of calls) expect((await call.set(as(stranger))).status).toBe(403);
    expect((await charge.reload()).status).toBe('open');
  });

  it('a mentee reaches only their own page', async () => {
    expect((await request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`).set(as(maya))).status).toBe(403);
    expect((await request(app).get('/api/admin/absence-credits').set(as(maya))).status).toBe(403);
    const mine = await request(app).get('/api/mentee/absence-credits').set(as(maya));
    expect(mine.status).toBe(200);
    expect(mine.body.data.clans[0]).toMatchObject({ clanName: 'Harbor', owed: { PKR: 50000 }, creditsLeft: 0 });
    const none = await request(app).get('/api/mentee/absence-credits').set(as(stranger));
    expect(none.body.data.clans).toEqual([]);
  });

  it('refuses amounts sent as text or fractions', async () => {
    for (const expectedMinor of ['50000', 500.5]) {
      const res = await request(app).post(`/api/mentor/absence-credits/people/${maya.id}/settle`).set(as(mentor)).send(settleBody({ expectedMinor }));
      expect(res.status).toBe(400);
    }
  });
});

describe('admin routes', () => {
  const person = () => `/api/admin/absence-credits/clans/${clan.id}/people/${maya.id}`;
  const programAdmin = async (programId) => {
    const user = await seed.createMentee({ email: `pa-${randomUUID().slice(0, 6)}@test.com` });
    await models.RoleAssignment.create({ userId: user.id, role: 'program_admin', scopeType: 'program', scopeId: programId });
    return user;
  };

  it('an admin sees everyone, collects, and undoes it', async () => {
    const list = await request(app).get('/api/admin/absence-credits').set(as(admin));
    expect(list.status).toBe(200);
    expect(list.body.data.people[0]).toMatchObject({ name: expect.any(String), owed: { PKR: 50000 }, programName: 'Fellowship' });
    const paid = await request(app).post(`${person()}/settle`).set(as(admin)).send(settleBody());
    const [settlement] = paid.body.data.settlements;
    expect(settlement.canUndo).toBe(true);
    const undone = await request(app).post(`${person()}/settlements/${settlement.id}/undo`).set(as(admin));
    expect(undone.body.data.person.owed).toEqual({ PKR: 50000 });
    const log = await request(app).get('/api/admin/absence-credits/activity').set(as(admin));
    expect(log.body.data.events[0].type).toBe('payment_undone');
  });

  it('sends pictures, and gender only to someone who may edit the mentee', async () => {
    await maya.update({ gender: 'Female', profilePictureUrl: 'https://example.com/maya.jpg' });
    const { body: theirs } = await request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`).set(as(mentor));
    expect(theirs.data.people[0]).toMatchObject({ avatarUrl: expect.stringContaining('maya.jpg'), gender: 'female' });
    const { body: admins } = await request(app).get('/api/admin/absence-credits').set(as(admin));
    expect(admins.data.people[0]).toMatchObject({ avatarUrl: expect.stringContaining('maya.jpg'), gender: 'female' });

    const view = require('../../src/services/absenceCreditViewService');
    const [reader] = (await view.forAdmin(null, {}, [])).people;
    expect(reader.avatarUrl).toContain('maya.jpg');
    expect(reader).not.toHaveProperty('gender');
    // Somebody who left keeps their face beside what they owe.
    await models.ClanMembership.update({ status: 'removed' }, { where: { userId: maya.id } }).catch(() => models.ClanMembership.destroy({ where: { userId: maya.id } }));
    expect((await view.forAdmin(null, {}, null)).people[0]).toMatchObject({ inClan: false, avatarUrl: expect.stringContaining('maya.jpg') });
  });

  it('a program admin sees their own program and nothing of another', async () => {
    const other = await seed.createProgram({ createdBy: admin.id, name: 'Elsewhere' });
    const inside = await programAdmin(program.id);
    const outside = await programAdmin(other.id);
    expect((await request(app).get(person()).set(as(inside))).status).toBe(200);
    const list = await request(app).get('/api/admin/absence-credits').set(as(outside));
    expect(list.body.data.people).toEqual([]);
    expect((await request(app).get('/api/admin/absence-credits/activity').set(as(outside))).body.data.events).toEqual([]);
    expect((await request(app).get(person()).set(as(outside))).status).toBe(404);
    expect((await request(app).post(`${person()}/settle`).set(as(outside)).send(settleBody())).status).toBe(404);
    expect((await request(app).put('/api/admin/absence-credits/limits').set(as(inside)).send({ limits: { PKR: 200000 } })).status).toBe(403);
  });
});

describe('another workspace', () => {
  it('sees none of it', async () => {
    const other = await models.Organization.create({ name: 'Other', slug: 'other-workspace', status: 'active', timezone: 'UTC' });
    await runWithRequestContext({ organizationId: other.id }, async () => {
      for (const name of ['AbsenceCreditSetting', 'AbsenceCharge', 'AbsenceEvent']) expect(await models[name].count()).toBe(0);
      await expect(ledger.settle({ ...settleBody(), menteeId: maya.id }, mentor)).rejects.toMatchObject({ statusCode: 404 });
      expect(await ledger.tick()).toEqual({ posted: 0, reversed: 0 });
    });
    expect((await charge.reload()).status).toBe('open');
  });
});

describe('people with part of the access', () => {
  const join = (user, role) => models.ClanMembership.create({ clanId: clan.id, userId: user.id, role, status: 'active' });
  const waive = (user) => request(app).post(`/api/mentor/absence-credits/people/${maya.id}/waive`).set(as(user)).send({ clanId: clan.id, chargeIds: [charge.id], reason: 'friend' });
  const setAttendance = (user, attendance) => request(app).put(`/api/mentor/review/sessions/${charge.sessionId}/entries/${maya.id}`).set(as(user)).send({ attendance });
  const stillOwed = async () => expect(await charge.reload()).toMatchObject({ status: 'open', active: true });

  it('core team takes attendance but cannot touch, see or undo a fine', async () => {
    const core = await seed.createMentor({ email: 'core@test.com' });
    await join(core, 'core_team');
    const list = await request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`).set(as(core));
    expect(list.body.data).toEqual({ canManage: false });
    expect((await request(app).get(`/api/mentor/absence-credits/people/${maya.id}?clanId=${clan.id}`).set(as(core))).status).toBe(403);
    expect((await waive(core)).status).toBe(403);
    const excused = await setAttendance(core, 'excused');
    expect(excused.status).toBe(403);
    expect(excused.body.code).toBe('ABSENCE_ALREADY_CHARGED');
    expect((await request(app).delete(`/api/mentor/review/sessions/${charge.sessionId}`).set(as(core))).status).toBe(403);
    await stillOwed();
  });

  it('a co-mentor manages fines until the lead takes that away', async () => {
    const co = await seed.createMentor({ email: 'co@test.com' });
    await join(co, 'co_mentor');
    expect((await request(app).get(`/api/mentor/absence-credits?clanId=${clan.id}`).set(as(co))).body.data.canManage).toBe(true);
    await models.ClanMemberPermission.create({ clanId: clan.id, userId: co.id, denied: ['mentee.manage'] });
    expect((await waive(co)).status).toBe(403);
    await stillOwed();
    expect((await setAttendance(mentor, 'excused')).status).toBe(200);
    expect((await charge.reload()).active).toBe(false);
  });

  it('a wider role that only reads does not widen who can collect', async () => {
    const other = await seed.createProgram({ createdBy: admin.id, name: 'Other' });
    const mixed = await seed.createMentor({ email: 'mixed@test.com' });
    await models.RoleAssignment.create({ userId: mixed.id, role: 'program_admin', scopeType: 'program', scopeId: other.id });
    await models.RoleAssignment.create({ userId: mixed.id, role: 'analyst', scopeType: 'org' });
    const at = `/api/admin/absence-credits/clans/${clan.id}/people/${maya.id}`;
    expect((await request(app).get(at).set(as(mixed))).status).toBe(200);
    const res = await request(app).post(`${at}/waive`).set(as(mixed)).send({ chargeIds: [charge.id], reason: 'x' });
    expect(res.status).toBe(404);
    await stillOwed();
  });

  it('a mentee cannot join a finished review to clear a fine', async () => {
    const res = await request(app).post(`/api/mentee/review/${charge.sessionId}/join`).set(as(maya)).send({});
    expect(res.body.data?.present ?? false).toBe(false);
    await ledger.tick(new Date('2026-10-13T18:00:00Z'));
    expect((await models.CohortReviewEntry.findOne({ where: { menteeId: maya.id } })).attendance).toBe('absent');
    await stillOwed();
  });

  it('joining a live call still marks a mentee present, even over an earlier absent', async () => {
    const session = await models.CohortReviewSession.create({ mentorId: mentor.id, clanId: clan.id, sessionDate: '2026-10-17', status: 'in_progress', meetingStartedAt: new Date() });
    await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: maya.id, attendance: 'absent', status: 'pending' });
    const res = await request(app).post(`/api/mentee/review/${session.id}/join`).set(as(maya)).send({});
    expect(res.body.data.present).toBe(true);
  });

  it('starting the call again keeps an absence that was already charged', async () => {
    const video = require('../../src/config/reviewMeeting');
    const before = { ...video };
    Object.assign(video, { enabled: true, jitsiAppSecret: 'test-only' }); // live video is off in tests
    const started = await request(app).post(`/api/mentor/review/sessions/${charge.sessionId}/meeting/start`).set(as(mentor)).send({});
    Object.assign(video, before);
    expect(started.status).toBe(200);
    expect((await models.CohortReviewEntry.findOne({ where: { menteeId: maya.id } })).attendance).toBe('absent');
    await stillOwed();
  });

  it('nobody deletes a review to lose their own fine', async () => {
    await expect(ledger.removeReview({ id: charge.sessionId, clanId: clan.id }, maya, async () => {})).rejects.toMatchObject({ code: 'ABSENCE_OWN_RECORD' });
    await stillOwed();
  });
});
