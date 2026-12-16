'use strict';

/**
 * Absence credits are people's money. These tests are the rules written down:
 * what is charged, what is never charged, how a mistake is put right, and that
 * pressing twice, or two things happening at once, changes nothing.
 */

const { randomUUID } = require('crypto');
const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const ledger = require('../../src/services/absenceCreditLedgerService');
const settings = require('../../src/services/absenceCreditSettingsService');
const leave = require('../../src/services/absenceLeaveService');
const view = require('../../src/services/absenceCreditViewService');
const access = require('../../src/services/absenceCreditAccessService');
const reviews = require('../../src/services/cohortReviewService');
const orchestrator = require('../../src/services/notificationOrchestrator');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const START = new Date('2026-10-05T08:00:00Z'); // early in 2026-Q4
const at = (date, hour = 18) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00Z`);
const later = (date) => new Date(at(date).getTime() + 25 * HOUR);

let admin; let mentor; let maya; let omar; let program; let clan;

async function entitle(on) {
  const subscription = await models.OrganizationSubscription.findOne();
  await subscription.update({ overrides: { features: { absenceCredits: on } } });
}

/** Turn it on as if it had happened at START, with PKR 500 and 2 free credits. */
async function turnOn(target = clan, values = {}) {
  await settings.enable(target.id, mentor);
  await models.AbsenceCreditSetting.update(
    { startedOn: '2026-10-05', activeSince: START, activeFromDate: '2026-10-05', ...values }, { where: { clanId: target.id } },
  );
}

/** A finished review. marks: [[person, 'absent'], …] */
async function held(date, marks, target = clan, extra = {}) {
  const session = await models.CohortReviewSession.create({ mentorId: mentor.id, clanId: target.id, sessionDate: date, status: 'finished', finishedAt: at(date), ...extra });
  for (const [person, attendance] of marks) await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: person.id, attendance, status: 'pending' });
  return session;
}

/** Miss every date, and let the hourly pass post it. */
async function miss(person, ...dates) {
  const out = [];
  for (const date of dates) out.push(await held(date, [[person, 'absent']]));
  await ledger.tick(later(dates.at(-1)));
  return out;
}

const chargesOf = (person) => models.AbsenceCharge.findAll({ where: { menteeId: person.id }, order: [['sessionDate', 'ASC'], ['created_at', 'ASC']] });
const shape = async (person) => (await chargesOf(person)).map((c) => `${c.kind} ${c.status} ${c.amountMinor}`);
const openIds = async (person) => (await chargesOf(person)).filter((c) => c.status === 'open').map((c) => c.id);
const balance = async (person, target = clan) => (await view.people([await models.Clan.findByPk(target.id)])).find((p) => p.menteeId === person.id);
const collect = async (person, over = {}) => {
  const charges = (await chargesOf(person)).filter((c) => c.status === 'open');
  return ledger.settle({
    clanId: clan.id, menteeId: person.id, chargeIds: charges.map((c) => c.id), expectedMinor: charges.reduce((n, c) => n + c.amountMinor, 0),
    method: 'cash', requestKey: randomUUID(), ...over,
  }, mentor);
};
const mark = (session, person, attendance) => reviews.setEntry(mentor.id, session.id, person.id, { attendance });

beforeEach(async () => {
  await seed.cleanDb();
  admin = await seed.createAdmin();
  mentor = await seed.createMentor({ email: 'lead@test.com' });
  maya = await seed.createMentee({ email: 'maya@test.com' });
  omar = await seed.createMentee({ email: 'omar@test.com' });
  program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  clan = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya, omar], name: 'Harbor' });
  await clan.update({ countries: ['Pakistan'] });
  await entitle(true);
  orchestrator.dispatch.mockClear();
});

describe('charging', () => {
  it('uses free credits first, then adds the clan fine', async () => {
    await turnOn();
    await miss(maya, '2026-10-10', '2026-10-17', '2026-10-24');
    expect(await shape(maya)).toEqual(['absence covered 0', 'absence covered 0', 'absence open 50000']);
    expect(await balance(maya)).toMatchObject({ absences: 3, unpaidFines: 1, owed: { PKR: 50000 } });
  });

  it('never charges excused, present or unmarked', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await held('2026-10-10', [[maya, 'excused'], [omar, null]]);
    await held('2026-10-17', [[maya, 'present'], [omar, null]]);
    await ledger.tick(later('2026-10-17'));
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('waits 24 hours after the review is finished', async () => {
    await turnOn();
    await held('2026-10-10', [[maya, 'absent']]);
    await ledger.tick(new Date(at('2026-10-10').getTime() + 23 * HOUR));
    expect(await models.AbsenceCharge.count()).toBe(0);
    await ledger.tick(new Date(at('2026-10-10').getTime() + 24 * HOUR));
    expect(await models.AbsenceCharge.count()).toBe(1);
  });

  it('ignores everything before the day it was turned on', async () => {
    await held('2026-10-03', [[maya, 'absent']]);
    // Held the day before, finished after it was turned on.
    await held('2026-10-04', [[maya, 'absent']], clan, { finishedAt: at('2026-10-05') });
    await turnOn(clan, { freeCredits: 0 });
    await ledger.tick(later('2026-10-10'));
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('ignores an open, reopened or cancelled review', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await held('2026-10-10', [[maya, 'absent']], clan, { status: 'in_progress', finishedAt: null });
    await held('2026-10-17', [[maya, 'absent']], clan, { finishedAt: null });
    await ledger.tick(later('2026-11-17'));
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('renews credits every quarter without carrying any over', async () => {
    await turnOn();
    await miss(maya, '2026-10-10', '2027-01-09', '2027-01-16', '2027-01-23');
    // One of two was left in Q4; Q1 still gets two, not three.
    expect(await shape(maya)).toEqual(['absence covered 0', 'absence covered 0', 'absence covered 0', 'absence open 50000']);
  });

  it('keeps each clan separate for someone in two', async () => {
    const other = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya], name: 'Atlas' });
    await turnOn(clan, { freeCredits: 1 });
    await turnOn(other, { freeCredits: 0, currency: 'EUR', fineMinor: 500 });
    await held('2026-10-10', [[maya, 'absent']]);
    await held('2026-10-10', [[maya, 'absent']], other);
    await ledger.tick(later('2026-10-10'));
    expect(await balance(maya)).toMatchObject({ owed: {} });
    expect(await balance(maya, other)).toMatchObject({ owed: { EUR: 500 } });
  });

  it('leaves out someone who is paused, and brings them back when they return', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const seat = (status) => models.ClanMembership.update({ status }, { where: { clanId: clan.id, userId: maya.id } });
    const listed = async () => (await view.forMentor(mentor, clan.id)).people.map((p) => p.menteeId);
    await seat('paused');
    await held('2026-10-10', [[maya, 'absent'], [omar, 'absent']]);
    await ledger.tick(later('2026-10-10'));
    expect(await shape(maya)).toEqual([]);
    expect(await listed()).toEqual([omar.id]);
    await seat('active');
    expect((await listed()).sort()).toEqual([maya.id, omar.id].sort());
  });

  it('keeps a paused person listed only while they owe', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    await models.ClanMembership.update({ status: 'paused' }, { where: { clanId: clan.id, userId: maya.id } });
    const row = async () => (await view.forMentor(mentor, clan.id)).people.find((p) => p.menteeId === maya.id);
    expect(await row()).toMatchObject({ inClan: false, paused: true, owed: { PKR: 50000 } });
    await collect(maya);
    expect(await row()).toBeUndefined();
  });

  it('does not charge someone who has left the clan', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await held('2026-10-10', [[maya, 'absent']]);
    await models.ClanMembership.update({ status: 'removed' }, { where: { userId: maya.id, clanId: clan.id } });
    await ledger.tick(later('2026-10-10'));
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('keeps the price of old charges when the fine changes', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    await settings.update(clan.id, { fineMinor: 80000, currency: 'PKR', freeCredits: 0 }, mentor);
    await miss(maya, '2026-10-17');
    expect(await shape(maya)).toEqual(['absence open 50000', 'absence open 80000']);
  });
});

describe('running twice and at once', () => {
  it('posts one charge however often the pass runs', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await held('2026-10-10', [[maya, 'absent'], [omar, 'absent']]);
    const now = later('2026-10-10');
    await Promise.all([ledger.tick(now), ledger.tick(now), ledger.tick(now), ledger.tick(now)]);
    await ledger.tick(now);
    expect(await models.AbsenceCharge.count()).toBe(2);
  });

  it('gives out the last credit once when two passes run together', async () => {
    await turnOn(clan, { freeCredits: 1 });
    await held('2026-10-10', [[maya, 'absent']]);
    await held('2026-10-17', [[maya, 'absent']]);
    const now = later('2026-10-17');
    await Promise.all([ledger.tick(now), ledger.tick(now)]);
    expect(await shape(maya)).toEqual(['absence covered 0', 'absence open 50000']);
  });

  it('the database itself refuses a second active charge for one review', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    const copy = (await chargesOf(maya))[0].toJSON();
    delete copy.id;
    await expect(models.AbsenceCharge.create(copy)).rejects.toMatchObject({ name: 'SequelizeUniqueConstraintError' });
  });

  it('a double click on collect records one payment', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    const body = { clanId: clan.id, menteeId: maya.id, chargeIds: await openIds(maya), expectedMinor: 50000, method: 'cash', requestKey: randomUUID() };
    const [a, b] = await Promise.all([ledger.settle(body, mentor), ledger.settle(body, mentor)]);
    expect(a.id).toBe(b.id);
    expect(await models.AbsenceSettlement.count()).toBe(1);
  });

  it('two people collecting the same fine: one succeeds, the other is told', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    const chargeIds = await openIds(maya);
    const body = () => ({ clanId: clan.id, menteeId: maya.id, chargeIds, expectedMinor: 50000, method: 'cash', requestKey: randomUUID() });
    const results = await Promise.allSettled([ledger.settle(body(), mentor), ledger.settle(body(), admin)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected').reason.code).toBe('ABSENCE_CHARGES_CHANGED');
    expect(await models.AbsenceSettlement.count()).toBe(1);
  });
});

describe('collecting', () => {
  beforeEach(() => turnOn(clan, { freeCredits: 0 }));

  it('never counts collected absences again, only new ones', async () => {
    await miss(maya, '2026-10-10', '2026-10-17');
    const payment = await collect(maya);
    expect(payment.amountMinor).toBe(100000);
    expect((await balance(maya)).owed).toEqual({});
    await ledger.tick(later('2026-10-20'));
    expect((await balance(maya)).owed).toEqual({});
    await miss(maya, '2026-10-24');
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
  });

  it('settles only what was selected', async () => {
    await miss(maya, '2026-10-10', '2026-10-17');
    const [first] = await openIds(maya);
    await collect(maya, { chargeIds: [first], expectedMinor: 50000 });
    expect(await shape(maya)).toEqual(['absence settled 50000', 'absence open 50000']);
  });

  it('records nothing when the total on screen is out of date', async () => {
    await miss(maya, '2026-10-10');
    await expect(collect(maya, { expectedMinor: 40000 })).rejects.toMatchObject({ code: 'ABSENCE_CHARGES_CHANGED', statusCode: 409 });
    expect(await shape(maya)).toEqual(['absence open 50000']);
  });

  it('refuses another person’s charge', async () => {
    await miss(maya, '2026-10-10');
    await expect(collect(maya, { menteeId: omar.id })).rejects.toMatchObject({ code: 'ABSENCE_CHARGES_CHANGED' });
  });

  it('waives with a reason, and refuses without one', async () => {
    await miss(maya, '2026-10-10');
    const body = { clanId: clan.id, menteeId: maya.id, chargeIds: await openIds(maya) };
    await expect(ledger.waive({ ...body, reason: '  ' }, mentor)).rejects.toMatchObject({ statusCode: 400 });
    await ledger.waive({ ...body, reason: 'Power cut' }, mentor);
    await ledger.tick(later('2026-10-10'));
    expect(await shape(maya)).toEqual(['absence waived 50000']);
  });

  it('nobody handles their own record', async () => {
    await miss(maya, '2026-10-10');
    const body = { clanId: clan.id, menteeId: maya.id, chargeIds: await openIds(maya) };
    await expect(ledger.settle({ ...body, expectedMinor: 50000, method: 'cash', requestKey: randomUUID() }, maya)).rejects.toMatchObject({ code: 'ABSENCE_OWN_RECORD' });
    await expect(ledger.waive({ ...body, reason: 'x' }, maya)).rejects.toMatchObject({ code: 'ABSENCE_OWN_RECORD' });
  });
});

describe('correcting a mark', () => {
  it('removes an open fine', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await mark(session, maya, 'excused');
    expect(await shape(maya)).toEqual(['absence reversed 50000']);
    expect(await balance(maya)).toMatchObject({ owed: {}, absences: 0 });
  });

  it('gives a credit back, and it covers the oldest open fine of that quarter', async () => {
    await turnOn(clan, { freeCredits: 1 });
    const [first] = await miss(maya, '2026-10-10', '2026-10-17', '2026-10-24');
    expect((await balance(maya)).owed).toEqual({ PKR: 100000 });
    await mark(first, maya, 'present');
    expect(await shape(maya)).toEqual(['absence reversed 0', 'absence covered 0', 'absence open 50000']);
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
  });

  it('a returned credit does not reach into another quarter', async () => {
    await turnOn(clan, { freeCredits: 1 });
    const [first] = await miss(maya, '2026-10-10', '2027-01-09', '2027-01-16');
    await mark(first, maya, 'present');
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
  });

  it('turns a paid fine into a refund, which can be given back', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await collect(maya);
    await mark(session, maya, 'excused');
    expect((await balance(maya)).owed).toEqual({ PKR: -50000 });
    expect((await collect(maya)).amountMinor).toBe(-50000);
    expect((await balance(maya)).owed).toEqual({});
  });

  it('takes the refund back, without charging twice, when they are marked absent again', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await collect(maya);
    await mark(session, maya, 'excused');
    await mark(session, maya, 'absent');
    expect(await shape(maya)).toEqual(['absence settled 50000', 'refund reversed -50000']);
    expect((await balance(maya)).owed).toEqual({});
  });

  it('charges again only after the refund was really given back', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await collect(maya);
    await mark(session, maya, 'excused');
    await collect(maya);
    await mark(session, maya, 'absent');
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
  });

  it('a new call wiping the marks does not touch charges until the review is finished again', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await session.update({ status: 'in_progress', finishedAt: null });
    await models.CohortReviewEntry.update({ attendance: null }, { where: { sessionId: session.id } });
    await ledger.tick(later('2026-10-12'));
    expect(await shape(maya)).toEqual(['absence open 50000']);
    await models.CohortReviewEntry.update({ attendance: 'present' }, { where: { sessionId: session.id } });
    await session.update({ status: 'finished', finishedAt: at('2026-10-12') });
    await ledger.tick(later('2026-10-12'));
    expect(await shape(maya)).toEqual(['absence reversed 50000']);
  });

  it('a co-mentor cannot excuse themselves', async () => {
    await turnOn(clan, { freeCredits: 0 });
    const [session] = await miss(maya, '2026-10-10');
    await models.ClanMembership.create({ clanId: clan.id, userId: maya.id, role: 'co_mentor', status: 'active' });
    await expect(reviews.setEntry(maya.id, session.id, maya.id, { attendance: 'excused' })).rejects.toMatchObject({ code: 'ABSENCE_OWN_RECORD' });
    expect(await shape(maya)).toEqual(['absence open 50000']);
  });
});

describe('the review itself changing', () => {
  beforeEach(() => turnOn(clan, { freeCredits: 0 }));

  it('deleting a review removes open fines and refunds paid ones', async () => {
    const session = await held('2026-10-10', [[maya, 'absent'], [omar, 'absent']]);
    await ledger.tick(later('2026-10-10'));
    await collect(omar);
    await reviews.deleteSession(mentor.id, session.id);
    expect(await models.CohortReviewSession.count({ where: { id: session.id } })).toBe(0);
    expect((await balance(maya)).owed).toEqual({});
    expect((await balance(omar)).owed).toEqual({ PKR: -50000 });
    await ledger.tick(later('2026-10-11'));
    expect((await balance(maya)).owed).toEqual({});
  });

  it('moves a date inside the quarter, and refuses another quarter once charged', async () => {
    const [session] = await miss(maya, '2026-10-10');
    await reviews.updateSession(mentor.id, session.id, { sessionDate: '2026-10-11' });
    expect(String((await chargesOf(maya))[0].sessionDate)).toBe('2026-10-11');
    await expect(reviews.updateSession(mentor.id, session.id, { sessionDate: '2027-01-02' })).rejects.toMatchObject({ code: 'ABSENCE_REVIEW_CHARGED' });
    expect(String((await session.reload()).sessionDate)).toBe('2026-10-11');
  });
});

describe('undoing a payment', () => {
  const undo = (payment) => ledger.undoSettlement({ settlementId: payment.id, clanId: clan.id, menteeId: payment.menteeId }, admin);
  beforeEach(() => turnOn(clan, { freeCredits: 0 }));

  it('opens the fines again, keeps the payment on record, and works once', async () => {
    await miss(maya, '2026-10-10', '2026-10-17');
    const payment = await collect(maya);
    await Promise.all([undo(payment), undo(payment)]);
    expect((await balance(maya)).owed).toEqual({ PKR: 100000 });
    expect((await payment.reload()).undoneAt).not.toBeNull();
    expect(payment.items).toHaveLength(2);
    expect(await models.AbsenceEvent.count({ where: { type: 'payment_undone' } })).toBe(1);
  });

  it('drops an open refund: never paid and not absent means nothing either way', async () => {
    const [session] = await miss(maya, '2026-10-10');
    const payment = await collect(maya);
    await mark(session, maya, 'excused');
    await undo(payment);
    expect((await balance(maya)).owed).toEqual({});
    expect(await shape(maya)).toEqual(['absence reversed 50000', 'refund reversed -50000']);
  });

  it('is refused while part of it was given back, and allowed once that is undone too', async () => {
    const [session] = await miss(maya, '2026-10-10');
    const payment = await collect(maya);
    await mark(session, maya, 'excused');
    const refund = await collect(maya);
    await expect(undo(payment)).rejects.toMatchObject({ code: 'ABSENCE_ALREADY_REFUNDED' });
    await undo(refund);
    await undo(payment);
    expect((await balance(maya)).owed).toEqual({});
  });

  it('finds nothing when the payment is named with another clan', async () => {
    const other = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya], name: 'Atlas' });
    await miss(maya, '2026-10-10');
    const payment = await collect(maya);
    await expect(ledger.undoSettlement({ settlementId: payment.id, clanId: other.id, menteeId: maya.id }, admin)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('turning it off and on', () => {
  it('never charges a review held while the clan had it off', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    await settings.disable(clan.id, mentor);
    await miss(maya, '2026-10-17');
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
    await settings.enable(clan.id, mentor);
    await models.AbsenceCreditSetting.update({ activeSince: at('2026-10-20'), activeFromDate: '2026-10-20' }, { where: { clanId: clan.id } });
    await miss(maya, '2026-10-24');
    expect((await balance(maya)).owed).toEqual({ PKR: 100000 });
    expect(String((await models.AbsenceCreditSetting.findOne()).startedOn)).toBe('2026-10-05');
  });

  it('losing the paid extra turns the clans off, and getting it back does not charge the gap', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await entitle(false);
    await miss(maya, '2026-10-10');
    expect(await models.AbsenceCharge.count()).toBe(0);
    await entitle(true);
    await ledger.tick(later('2026-10-12'));
    expect(await models.AbsenceCharge.count()).toBe(0);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(false);
  });

  it('what is owed can still be collected after it is off', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    await settings.disable(clan.id, mentor);
    expect((await collect(maya)).amountMinor).toBe(50000);
  });

  it('a mentor turns it on without asking, and the workspace comes on with it', async () => {
    await (await models.OrganizationSubscription.findOne()).update({ overrides: { limits: { members: 900 } } });
    expect(await access.status()).toEqual({ status: 'available' });
    await settings.enable(clan.id, mentor);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(true);
    expect(await access.status()).toEqual({ status: 'active' });
    // What was agreed for this workspace before is untouched.
    expect((await models.OrganizationSubscription.findOne()).overrides).toEqual({ limits: { members: 900 }, features: { absenceCredits: true } });
    expect(await access.inUse()).toMatchObject([{ startedBy: expect.any(String) }]);
  });

  it('a request left over from when admins had to agree does not get in the way', async () => {
    await (await models.OrganizationSubscription.findOne()).update({ overrides: {} });
    await models.AbsenceCreditRequest.create({ status: 'requested', requestedBy: mentor.id, requestedAt: new Date() });
    await settings.enable(clan.id, mentor);
    expect(await access.status()).toEqual({ status: 'active' });
    expect(await models.AbsenceCreditRequest.count()).toBe(1);
  });

  it('a mentor can turn it off and on again alone', async () => {
    await settings.enable(clan.id, mentor);
    await settings.disable(clan.id, mentor);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(false);
    await settings.enable(clan.id, mentor);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(true);
  });

  it('enabling twice at once makes one setting and tells each mentee once', async () => {
    await Promise.all([settings.enable(clan.id, mentor), settings.enable(clan.id, mentor)]);
    expect(await models.AbsenceCreditSetting.count()).toBe(1);
    expect(orchestrator.dispatch).toHaveBeenCalledTimes(2);
  });
});

describe('currency and limits', () => {
  it('starts in the clan’s country, then the mentor’s, then the timezone', async () => {
    expect(await settings.suggestedCurrency(clan)).toBe('PKR');
    await clan.update({ countries: [] });
    await mentor.update({ countryCode: 'DE' });
    expect(await settings.suggestedCurrency(clan)).toBe('EUR');
    await mentor.update({ countryCode: null, country: null });
    await models.UserSettings.destroy({ where: { userId: mentor.id } });
    await models.UserSettings.create({ userId: mentor.id, timezone: 'Asia/Dubai' });
    expect(await settings.suggestedCurrency(clan)).toBe('AED');
    await clan.update({ countries: ['Nigeria'] });
    expect(await settings.suggestedCurrency(clan)).toBe('USD');
  });

  it('locks the currency while anybody has an open amount', async () => {
    await turnOn(clan, { freeCredits: 0 });
    await miss(maya, '2026-10-10');
    const change = () => settings.update(clan.id, { fineMinor: 500, currency: 'EUR', freeCredits: 2 }, mentor);
    await expect(change()).rejects.toMatchObject({ code: 'ABSENCE_CURRENCY_LOCKED' });
    await collect(maya);
    await change();
    expect(await shape(maya)).toEqual(['absence settled 50000']);
    expect((await chargesOf(maya))[0].currency).toBe('PKR');
  });

  it('a mentor cannot pass the limit, and the limit cannot go under a fine in use', async () => {
    await turnOn();
    await expect(settings.update(clan.id, { fineMinor: 100001, currency: 'PKR', freeCredits: 2 }, mentor)).rejects.toMatchObject({ code: 'ABSENCE_FINE_OVER_LIMIT' });
    await expect(settings.setLimits({ PKR: 40000 }, admin)).rejects.toMatchObject({ code: 'ABSENCE_LIMIT_BELOW_FINE' });
    await settings.setLimits({ PKR: 200000 }, admin);
    const saved = await settings.update(clan.id, { fineMinor: 200000, currency: 'PKR', freeCredits: 2 }, mentor);
    expect(saved.fineMinor).toBe(200000);
  });

  it('refuses a fine that is not a whole number of minor units', async () => {
    await turnOn();
    for (const fineMinor of [0, -5, 10.5, '500', NaN]) {
      await expect(settings.update(clan.id, { fineMinor, currency: 'PKR', freeCredits: 2 }, mentor)).rejects.toMatchObject({ statusCode: 400 });
    }
  });
});

describe('leave', () => {
  const soon = () => new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
  const upcoming = (date) => models.CohortReviewSession.create({ mentorId: mentor.id, clanId: clan.id, sessionDate: date, status: 'in_progress' });
  const finish = (session) => session.update({ status: 'finished', finishedAt: new Date() });
  // The review is dated in the real future, so the clan has to be on from the real present.
  const turnOnNow = () => settings.enable(clan.id, mentor)
    .then(() => models.AbsenceCreditSetting.update({ freeCredits: 0 }, { where: { clanId: clan.id } }));

  it('an approved request excuses them in that review and is never charged', async () => {
    await turnOnNow();
    const session = await upcoming(soon());
    const row = await leave.request(maya, { clanId: clan.id, sessionDate: soon(), reason: 'Exam' });
    await expect(leave.request(maya, { clanId: clan.id, sessionDate: soon(), reason: 'Again' })).rejects.toMatchObject({ code: 'ABSENCE_LEAVE_EXISTS' });
    await leave.decide(mentor, { clanId: clan.id, id: row.id, approved: true });
    const entry = await models.CohortReviewEntry.findOne({ where: { sessionId: session.id, menteeId: maya.id } });
    expect(entry.attendance).toBe('excused');
    // Even if somebody marks them absent by mistake afterwards.
    await entry.update({ attendance: 'absent' });
    await finish(session);
    await ledger.tick(new Date(Date.now() + 2 * DAY));
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('is already applied when the review is created later', async () => {
    await turnOnNow();
    const date = soon();
    await models.AbsenceLeaveRequest.create({ clanId: clan.id, menteeId: maya.id, sessionDate: date, reason: 'Exam', status: 'approved' });
    const session = await reviews.createSession(mentor.id, { date, clanId: clan.id });
    expect(session.entries.find((e) => e.menteeId === maya.id).attendance).toBe('excused');
    expect(session.entries.find((e) => e.menteeId === omar.id).attendance).toBeNull();
  });

  it('a declined request still counts as an absence, and is answered once', async () => {
    await turnOnNow();
    const session = await upcoming(soon());
    const row = await leave.request(maya, { clanId: clan.id, sessionDate: soon(), reason: 'Trip' });
    await leave.decide(mentor, { clanId: clan.id, id: row.id, approved: false });
    await expect(leave.decide(mentor, { clanId: clan.id, id: row.id, approved: true })).rejects.toMatchObject({ code: 'ABSENCE_LEAVE_DECIDED' });
    await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: maya.id, attendance: 'absent', status: 'pending' });
    await finish(session);
    await ledger.tick(new Date(Date.now() + 2 * DAY));
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
  });

  it('only for a coming review of their own clan', async () => {
    await turnOnNow();
    await expect(leave.request(maya, { clanId: clan.id, sessionDate: '2020-01-01', reason: 'x' })).rejects.toMatchObject({ code: 'ABSENCE_LEAVE_DATE' });
    await expect(leave.request(mentor, { clanId: clan.id, sessionDate: soon(), reason: 'x' })).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('absences from before it was turned on', () => {
  const add = async (from, user = mentor) => {
    const seen = await ledger.previewEarlier(clan.id, from);
    return ledger.addEarlier(clan.id, { from, expectedCount: seen.count, expectedMinor: seen.totalMinor }, user);
  };
  const before = async () => {
    const sessions = [
      await held('2026-08-01', [[maya, 'absent']]),
      await held('2026-09-20', [[maya, 'absent'], [omar, 'present']]),
      await held('2026-10-02', [[maya, 'absent'], [omar, null]]),
      await held('2026-10-03', [[maya, 'excused'], [omar, 'absent']]),
    ];
    await turnOn();
    orchestrator.dispatch.mockClear();
    return sessions;
  };

  beforeEach(() => { jest.spyOn(Date, 'now').mockReturnValue(at('2026-10-06').getTime()); });
  afterEach(() => Date.now.mockRestore());

  it('are shown first and written only when asked', async () => {
    await before();
    await ledger.tick(later('2026-10-06'));
    const seen = await ledger.previewEarlier(clan.id, '2026-09-01');
    expect(seen).toMatchObject({ reviews: 3, unmarked: 1, count: 3, totalMinor: 150000, currency: 'PKR' });
    expect(seen.people.map((p) => p.dates)).toEqual([['2026-09-20', '2026-10-02'], ['2026-10-03']]);
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('are all fined, and the free absences stay whole', async () => {
    await before();
    await add('2026-09-01');
    expect(await shape(maya)).toEqual(['absence open 50000', 'absence open 50000']);
    expect(await balance(maya)).toMatchObject({ creditsLeft: 2, absences: 2, owed: { PKR: 100000 } });
    expect(orchestrator.dispatch).toHaveBeenCalledTimes(2); // one each, not one per review
    // The next miss is the first to use a credit.
    await miss(maya, '2026-10-10');
    expect(await balance(maya)).toMatchObject({ creditsLeft: 1, owed: { PKR: 100000 } });
  });

  it('leave out someone who is paused', async () => {
    await before();
    await models.ClanMembership.update({ status: 'paused' }, { where: { clanId: clan.id, userId: maya.id } });
    expect((await ledger.previewEarlier(clan.id, '2026-09-01')).people.map((p) => p.menteeId)).toEqual([omar.id]);
  });

  it('are added once, however often it is pressed', async () => {
    await before();
    const seen = await ledger.previewEarlier(clan.id, '2026-09-01');
    const body = { from: '2026-09-01', expectedCount: seen.count, expectedMinor: seen.totalMinor };
    const tries = await Promise.allSettled([1, 2, 3].map(() => ledger.addEarlier(clan.id, body, mentor)));
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    expect(await models.AbsenceCharge.count()).toBe(3);
    expect((await ledger.previewEarlier(clan.id, '2026-09-01')).count).toBe(0);
    await add('2026-07-01'); // further back adds only the one that is new
    expect(await models.AbsenceCharge.count()).toBe(4);
  });

  it('are refused when a mark or the fine changed after the list was opened', async () => {
    const [, session] = await before();
    const seen = await ledger.previewEarlier(clan.id, '2026-09-01');
    const body = { from: '2026-09-01', expectedCount: seen.count, expectedMinor: seen.totalMinor };
    await mark(session, maya, 'excused');
    await expect(ledger.addEarlier(clan.id, body, mentor)).rejects.toMatchObject({ code: 'ABSENCE_CHARGES_CHANGED' });
    await mark(session, maya, 'absent');
    await models.AbsenceCreditSetting.update({ fineMinor: 70000 }, { where: {} });
    await expect(ledger.addEarlier(clan.id, body, mentor)).rejects.toMatchObject({ code: 'ABSENCE_CHARGES_CHANGED' });
    expect(await models.AbsenceCharge.count()).toBe(0);
  });

  it('can be excused afterwards, and a returned credit never pays for one', async () => {
    const [, session] = await before();
    await add('2026-09-01');
    await mark(session, maya, 'excused');
    expect((await balance(maya)).owed).toEqual({ PKR: 50000 });
    const [october] = await miss(maya, '2026-10-10');
    await mark(october, maya, 'present');
    expect(await balance(maya)).toMatchObject({ creditsLeft: 2, owed: { PKR: 50000 } });
  });

  it('can be collected like any other, and the hourly pass leaves them alone', async () => {
    await before();
    await add('2026-09-01');
    await ledger.tick(later('2026-10-06'));
    expect((await collect(maya)).amountMinor).toBe(100000);
    await ledger.tick(later('2026-10-07'));
    expect((await balance(maya)).owed).toEqual({});
  });

  it('need it to be on, and a date in the last year', async () => {
    await before();
    await expect(ledger.previewEarlier(clan.id, '2025-01-01')).rejects.toMatchObject({ statusCode: 400 });
    await settings.disable(clan.id, mentor);
    await expect(add('2026-09-01')).rejects.toMatchObject({ code: 'ABSENCE_CREDITS_OFF' });
  });
});

describe('an operator taking it away', () => {
  it('can refuse a workspace that never used it, from the console', async () => {
    const organizationId = (await models.Organization.findOne()).id;
    const billing = require('../../src/services/platformBillingService');
    await (await models.OrganizationSubscription.findOne()).update({ overrides: {} });
    await billing.setOverrides(admin, organizationId, { features: { absenceCredits: false }, reason: 'Not for them' });
    expect(await access.status()).toEqual({ status: 'off' });
    await expect(settings.enable(clan.id, mentor)).rejects.toMatchObject({ code: 'ABSENCE_CREDITS_OFF' });
    await billing.setOverrides(admin, organizationId, { features: { absenceCredits: true }, reason: 'Agreed' });
    await settings.enable(clan.id, mentor);
    expect(await access.status()).toEqual({ status: 'active' });
  });

  it.each([['off', { features: { absenceCredits: false } }], ['inherit', {}]])('set to %s, clans stop and mentors cannot turn it back on', async (_, overrides) => {
    const organizationId = (await models.Organization.findOne()).id;
    const set = async (value) => {
      await (await models.OrganizationSubscription.findOne()).update({ overrides: value });
      await access.entitlementChanged(organizationId);
    };
    await (await models.OrganizationSubscription.findOne()).update({ overrides: {} });
    await settings.enable(clan.id, mentor);
    await set(overrides);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(false);
    expect(await access.status()).toEqual({ status: 'off' });
    await expect(settings.enable(clan.id, mentor)).rejects.toMatchObject({ code: 'ABSENCE_CREDITS_OFF', statusCode: 403 });
    expect(await access.inUse()).toEqual([]);

    await set({ features: { absenceCredits: true } });
    await settings.enable(clan.id, mentor);
    expect((await models.AbsenceCreditSetting.findOne()).enabled).toBe(true);
  });
});
