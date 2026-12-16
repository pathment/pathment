'use strict';

/**
 * A mentee pays outside Pathment and sends proof; somebody who handles the
 * clan's money confirms it. What these hold: sending settles nothing, one
 * transfer pays once, and whatever happened to a fine while the payment waited,
 * the books end up as if it had been recorded the day it was sent.
 */

const { randomUUID } = require('crypto');
const request = require('supertest');
const app = require('../../src/index');
const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const storage = require('../../src/utils/cloudinaryUpload');
const ledger = require('../../src/services/absenceCreditLedgerService');
const payments = require('../../src/services/absencePaymentService');
const view = require('../../src/services/absenceCreditViewService');
const reviews = require('../../src/services/cohortReviewService');
const orchestrator = require('../../src/services/notificationOrchestrator');

/** The smallest thing that reads as a PNG; `seedByte` makes each one a different file. */
function png(seedByte = 1) {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(400, 16); b.writeUInt32BE(800, 20); b[39] = seedByte;
  return b;
}
let shots = 0;
const shot = () => { shots += 1; return { buffer: png(shots % 250) }; };

const ACCOUNT = { label: 'JazzCash', accountName: 'Lead Mentor', accountNumber: '0300 1234567' };
let admin; let mentor; let co; let stranger; let maya; let omar; let program; let clan;
const as = (user) => ({ Authorization: seed.authHeader(user) });

const fine = async (person, date, extra = {}) => {
  const session = await models.CohortReviewSession.create({ mentorId: mentor.id, clanId: clan.id, sessionDate: date, status: 'finished', finishedAt: new Date(`${date}T18:00:00Z`) });
  await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: person.id, attendance: 'absent', status: 'pending' });
  await ledger.tick(new Date(new Date(`${date}T18:00:00Z`).getTime() + 25 * 3600000));
  return { session, charge: await models.AbsenceCharge.findOne({ where: { sessionId: session.id, menteeId: person.id, active: true } }), ...extra };
};
const body = (charges, over = {}) => ({
  clanId: clan.id, chargeIds: charges.map((c) => c.id), expectedMinor: charges.reduce((n, c) => n + c.amountMinor, 0),
  reference: `TX${randomUUID().slice(0, 8)}`, requestKey: randomUUID(), ...over,
});
const send = (person, charges, over, file = shot()) => payments.send(person, body(charges, over), file);
const where = (payment) => ({ clanId: clan.id, paymentId: payment.id });
const row = async (person) => (await view.people([await models.Clan.findByPk(clan.id)])).find((p) => p.menteeId === person.id);
const shape = async (person) => (await models.AbsenceCharge.findAll({ where: { menteeId: person.id }, order: [['sessionDate', 'ASC'], ['created_at', 'ASC']] })).map((c) => `${c.kind} ${c.status} ${c.amountMinor}${c.active ? '' : ' inactive'}`);
const told = (event) => orchestrator.dispatch.mock.calls.map(([n]) => n).filter((n) => n.eventKey === event);

beforeEach(async () => {
  await seed.cleanDb();
  admin = await seed.createAdmin();
  mentor = await seed.createMentor({ email: 'lead@test.com' });
  co = await seed.createMentor({ email: 'co@test.com' });
  stranger = await seed.createMentor({ email: 'other@test.com' });
  maya = await seed.createMentee({ email: 'maya@test.com' });
  omar = await seed.createMentee({ email: 'omar@test.com' });
  program = await seed.createProgram({ createdBy: admin.id, name: 'Fellowship' });
  clan = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya, omar], name: 'Harbor' });
  await models.ClanMembership.create({ clanId: clan.id, userId: co.id, role: 'co_mentor', status: 'active' });
  await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: stranger, name: 'Atlas' });
  await models.OrganizationSubscription.update({ overrides: { features: { absenceCredits: true } } }, { where: {} });
  await models.AbsenceCreditSetting.create({ clanId: clan.id, enabled: true, fineMinor: 50000, currency: 'PKR', freeCredits: 0, startedOn: '2026-10-05', activeSince: new Date('2026-10-05'), activeFromDate: '2026-10-05' });
  orchestrator.dispatch.mockClear();
  storage.uploadToCloudinary.mockClear();
  storage.deleteFromCloudinary.mockClear();
});

describe('where to pay', () => {
  it('is saved per clan, kept in the log without the number, and the other mentor is told', async () => {
    await payments.saveDetails(clan.id, { accounts: [ACCOUNT], note: 'Write your name' }, mentor);
    const { payTo } = await view.forMentor(mentor, clan.id);
    expect(payTo).toEqual({ accounts: [{ ...ACCOUNT, id: expect.any(String) }], note: 'Write your name' });
    const event = await models.AbsenceEvent.findOne({ where: { type: 'payment_details_changed' } });
    expect(event.text).toBe('Payment details changed: JazzCash ending 4567');
    expect(told('absence_payment_sent').map((n) => n.recipients)).toEqual([[{ userId: co.id }]]);

    // Saving the same again is not a change; editing keeps the id.
    await payments.saveDetails(clan.id, { accounts: payTo.accounts, note: 'Write your name' }, mentor);
    expect(await models.AbsenceEvent.count()).toBe(1);
    await payments.saveDetails(clan.id, { accounts: [{ ...payTo.accounts[0], label: 'Bank' }], note: '' }, mentor);
    expect((await view.forMentor(mentor, clan.id)).payTo.accounts[0]).toMatchObject({ id: payTo.accounts[0].id, label: 'Bank' });
  });

  it('tells everybody who may handle the money, also when they only cover the clan', async () => {
    const cover = await seed.createMentor({ email: 'cover@test.com' });
    const granted = await seed.createMentor({ email: 'granted@test.com' });
    await models.CrossClanAssignment.create({ userId: cover.id, toClanId: clan.id, kind: 'cover', status: 'active' });
    for (const u of [cover, granted]) await models.RoleAssignment.create({ userId: u.id, role: 'co_mentor', scopeType: 'clan', scopeId: clan.id });
    await models.CrossClanAssignment.create({ userId: stranger.id, toClanId: clan.id, kind: 'cover', status: 'pending' });
    expect((await payments._handlers(clan.id)).sort()).toEqual([mentor.id, co.id, cover.id, granted.id].sort());
  });

  it('is shown only to a mentee who owes something', async () => {
    await payments.saveDetails(clan.id, { accounts: [ACCOUNT], note: '' }, mentor);
    await fine(maya, '2026-10-10');
    expect((await view.forMentee(maya)).clans[0].payTo.accounts).toHaveLength(1);
    expect((await view.forMentee(omar)).clans[0].payTo).toBeNull();
  });

  it('is in the email about a new fine, while the bell only says where to look', async () => {
    await payments.saveDetails(clan.id, { accounts: [ACCOUNT], note: '<b>Write your name</b>' }, mentor);
    await fine(maya, '2026-10-10');
    const [notice] = told('absence_credits_update');
    expect(notice.payload.message).toContain('see where to pay');
    expect(notice.payload.message).not.toContain('1234567');
    for (const body of [notice.payload.emailBodyHtml, notice.payload.emailPlainBody]) {
      for (const part of ['JazzCash', 'Lead Mentor', '0300 1234567', 'PKR 500', 'I have paid']) expect(body).toContain(part === 'I have paid' && body.includes('&quot;') ? '&quot;I have paid&quot;' : part);
    }
    expect(notice.payload.emailBodyHtml).toContain('&lt;b&gt;Write your name');
  });

  it('is left out of the email while no account is saved', async () => {
    await fine(maya, '2026-10-10');
    expect(told('absence_credits_update')[0].payload).not.toHaveProperty('emailBodyHtml');
  });
});

describe('sending a payment', () => {
  it('leaves the fine unpaid, tells the mentors, and stores the picture privately', async () => {
    await payments.saveDetails(clan.id, { accounts: [ACCOUNT], note: '' }, mentor);
    orchestrator.dispatch.mockClear();
    const { accounts } = (await view.forMentor(mentor, clan.id)).payTo;
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await send(maya, [charge], { accountId: accounts[0].id });
    expect(sent).toMatchObject({ status: 'waiting', amountMinor: 50000, paidTo: 'JazzCash ending 4567' });
    expect(await row(maya)).toMatchObject({ owed: { PKR: 50000 }, collected: {}, paymentWaiting: true });
    expect(storage.uploadToCloudinary.mock.calls[0][3]).toMatchObject({ type: 'authenticated' });
    expect(told('absence_payment_sent').map((n) => n.recipients[0].userId).sort()).toEqual([mentor.id, co.id].sort());
    expect((await view.forMentor(mentor, clan.id)).payments).toHaveLength(1);
  });

  it('refuses what could not be confirmed, and stores nothing', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const { charge: his } = await fine(omar, '2026-10-17');
    const codes = [
      [() => send(maya, [charge], { expectedMinor: 100 }), 'ABSENCE_CHARGES_CHANGED'],
      [() => send(maya, [his]), 'ABSENCE_CHARGES_CHANGED'],
      [() => send(maya, [charge, his]), 'ABSENCE_CHARGES_CHANGED'],
    ];
    for (const [call, code] of codes) await expect(call()).rejects.toMatchObject({ code });
    await expect(send(maya, [charge], {}, { buffer: Buffer.from('<svg onload=alert(1)>') })).rejects.toThrow(/PNG or JPG/);
    await expect(send(maya, [charge], {}, null)).rejects.toThrow(/PNG or JPG/);
    await expect(send(maya, [charge], { reference: '--- -' })).rejects.toThrow(/transaction ID/);
    expect(storage.uploadToCloudinary).not.toHaveBeenCalled();
    expect(await models.AbsencePayment.count()).toBe(0);
  });

  it('takes one transaction ID and one screenshot once, however they are typed', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const { charge: his } = await fine(omar, '2026-10-17');
    const file = shot();
    const first = await send(maya, [charge], { reference: 'FT-2410 99' }, file);
    await expect(send(omar, [his], { reference: 'ft241099' })).rejects.toMatchObject({ code: 'ABSENCE_REFERENCE_USED' });
    await expect(send(omar, [his], {}, file)).rejects.toMatchObject({ code: 'ABSENCE_PROOF_USED' });
    // Rejected, it was never used.
    await payments.reject(where(first), 'Not received', mentor);
    expect((await send(omar, [his], { reference: 'ft241099' }, file)).status).toBe('waiting');
  });

  it('counts two presses, and two at once, as one', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const input = body([charge]);
    const file = shot();
    const both = await Promise.all([payments.send(maya, input, file), payments.send(maya, input, file)].map((p) => p.catch((e) => e)));
    const again = await payments.send(maya, input, file);
    expect(await models.AbsencePayment.count()).toBe(1);
    expect(both.some((r) => r.id === again.id)).toBe(true);
  });

  it('waits one at a time, and can be withdrawn', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const { charge: second } = await fine(maya, '2026-10-17');
    const sent = await send(maya, [charge]);
    await expect(send(maya, [second])).rejects.toMatchObject({ code: 'ABSENCE_PAYMENT_WAITING' });
    await expect(payments.withdraw(omar, sent.id)).rejects.toMatchObject({ statusCode: 404 });
    await payments.withdraw(maya, sent.id);
    expect(storage.deleteFromCloudinary).toHaveBeenCalledWith('pathment/test/mock-file', 'image', { type: 'authenticated' });
    await expect(payments.confirm(where(sent), mentor)).rejects.toMatchObject({ code: 'ABSENCE_PAYMENT_DECIDED' });
    expect((await send(maya, [charge, second])).amountMinor).toBe(100000);
  });

  it('is named before its clan is deleted, and its proof survives if it is deleted anyway', async () => {
    const { charge } = await fine(maya, '2026-10-12');
    const sent = await send(maya, [charge]);
    const { blockers } = await require('../../src/services/clanDeletionService').preview(clan.id);
    expect(blockers.map((b) => b.key)).toContain('absence_payments');
    await models.AbsencePayment.update({ clanId: null }, { where: { id: sent.id } });
    await expect(payments.withdraw(maya, sent.id)).rejects.toMatchObject({ statusCode: 404 });
    expect(storage.deleteFromCloudinary).not.toHaveBeenCalled();
  });

  it('blocks settling or waiving the same fines by hand until it is answered', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const { charge: other } = await fine(maya, '2026-10-17');
    const sent = await send(maya, [charge]);
    const settle = (c) => ledger.settle({ clanId: clan.id, menteeId: maya.id, chargeIds: [c.id], expectedMinor: 50000, method: 'cash', requestKey: randomUUID() }, mentor);
    await expect(settle(charge)).rejects.toMatchObject({ code: 'ABSENCE_PAYMENT_WAITING' });
    await expect(ledger.waive({ clanId: clan.id, menteeId: maya.id, chargeIds: [charge.id], reason: 'x' }, mentor)).rejects.toMatchObject({ code: 'ABSENCE_PAYMENT_WAITING' });
    await settle(other);
    await payments.reject(where(sent), 'Wrong amount', mentor);
    await settle(charge);
    expect(await shape(maya)).toEqual(['absence settled 50000', 'absence settled 50000']);
  });
});

describe('answering it', () => {
  it('records the money once, even when two mentors press confirm together', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await send(maya, [charge]);
    orchestrator.dispatch.mockClear();
    const answers = await Promise.all([payments.confirm(where(sent), mentor), payments.confirm(where(sent), co)]);
    expect(answers.map((a) => a.status)).toEqual(['confirmed', 'confirmed']);
    expect(await models.AbsenceSettlement.count()).toBe(1);
    expect(await row(maya)).toMatchObject({ owed: {}, collected: { PKR: 50000 }, paymentWaiting: false });
    expect(told('absence_credits_update').map((n) => n.payload.title)).toEqual(['Harbor: payment of PKR 500 confirmed']);
    const detail = await view.person(clan.id, maya.id);
    expect(detail.settlements[0].payment).toMatchObject({ id: sent.id, reference: sent.reference });
  });

  it('a rejection needs a reason, reaches the mentee, and leaves the fine open', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await send(maya, [charge]);
    await expect(payments.reject(where(sent), '  ', mentor)).rejects.toThrow(/what is wrong/);
    await payments.reject(where(sent), 'Nothing arrived', mentor);
    expect(told('absence_credits_update').at(-1).payload.message).toContain('Nothing arrived');
    expect((await view.forMentee(maya)).clans[0]).toMatchObject({ owed: { PKR: 50000 }, payments: [{ status: 'rejected', reason: 'Nothing arrived' }] });
    await expect(payments.confirm(where(sent), mentor)).rejects.toMatchObject({ code: 'ABSENCE_PAYMENT_DECIDED' });
  });

  it('nobody answers their own', async () => {
    await models.ClanMembership.create({ clanId: clan.id, userId: maya.id, role: 'co_mentor', status: 'active' });
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await send(maya, [charge]);
    await expect(payments.confirm(where(sent), maya)).rejects.toMatchObject({ code: 'ABSENCE_OWN_RECORD' });
    expect(told('absence_payment_sent').flatMap((n) => n.recipients.map((r) => r.userId))).not.toContain(maya.id);
  });

  it('a fine excused while the payment waited becomes money to give back', async () => {
    const { session, charge } = await fine(maya, '2026-10-10');
    const { charge: other } = await fine(maya, '2026-10-17');
    const sent = await send(maya, [charge, other]);
    await reviews.setEntry(mentor.id, session.id, maya.id, { attendance: 'excused' });
    expect((await row(maya)).owed).toEqual({ PKR: 50000 });
    await payments.confirm(where(sent), mentor);
    expect(await shape(maya)).toEqual(['absence settled 50000 inactive', 'refund open -50000', 'absence settled 50000']);
    expect((await row(maya)).owed).toEqual({ PKR: -50000 });
  });

  it('a fine that a returned credit covered while it waited gives the credit back', async () => {
    await models.AbsenceCreditSetting.update({ freeCredits: 1 }, { where: { clanId: clan.id } });
    const { session } = await fine(maya, '2026-10-10');
    const { charge } = await fine(maya, '2026-10-17');
    const sent = await send(maya, [charge]);
    await reviews.setEntry(mentor.id, session.id, maya.id, { attendance: 'excused' });
    expect(await shape(maya)).toEqual(['absence reversed 0 inactive', 'absence covered 0']);
    await payments.confirm(where(sent), mentor);
    expect(await shape(maya)).toEqual(['absence reversed 0 inactive', 'absence settled 50000']);
    const ctx = { clan, setting: await models.AbsenceCreditSetting.findOne({ where: { clanId: clan.id } }) };
    expect(await ledger.creditsLeft(ctx, maya.id, '2026-10-17')).toBe(1);
  });

  it('undoing it opens the fine, and the transaction ID can be sent again', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await send(maya, [charge], { reference: 'AB12345' });
    const { settlementId } = await payments.confirm(where(sent), mentor);
    await ledger.undoSettlement({ settlementId, clanId: clan.id, menteeId: maya.id }, admin);
    expect((await row(maya)).owed).toEqual({ PKR: 50000 });
    expect((await models.AbsencePayment.findByPk(sent.id)).status).toBe('undone');
    const again = await send(maya, [charge], { reference: 'AB12345' });
    await payments.confirm(where(again), mentor);
    expect((await row(maya)).collected).toEqual({ PKR: 50000 });
  });
});

describe('over HTTP', () => {
  const post = (user, charges, over = {}, file = png(251)) => {
    const input = body(charges, over);
    let call = request(app).post('/api/mentee/absence-credits/payments').set(as(user));
    for (const id of input.chargeIds) call = call.field('chargeIds', id);
    for (const key of ['clanId', 'expectedMinor', 'reference', 'requestKey']) call = call.field(key, String(input[key]));
    return call.attach('screenshot', file, { filename: 'shot.png', contentType: 'image/png' });
  };

  it('goes from the mentee’s phone to confirmed by the mentor', async () => {
    const saved = await request(app).put('/api/mentor/absence-credits/payment-details').set(as(mentor)).send({ clanId: clan.id, accounts: [ACCOUNT], note: '' });
    expect(saved.status).toBe(200);
    const { charge } = await fine(maya, '2026-10-10');
    const sent = await post(maya, [charge]);
    expect(sent.status).toBe(201);
    const id = sent.body.data.payment.id;
    const proof = await request(app).get(`/api/mentor/absence-credits/payments/${id}/proof?clanId=${clan.id}`).set(as(mentor));
    expect(proof.body.data.url).toBe('https://private.test/pathment/test/mock-file.png');
    expect((await request(app).get(`/api/mentee/absence-credits/payments/${id}/proof`).set(as(maya))).status).toBe(200);
    const done = await request(app).post(`/api/mentor/absence-credits/payments/${id}/confirm`).set(as(mentor)).send({ clanId: clan.id });
    expect(done.body.data.payment.status).toBe('confirmed');
    expect((await charge.reload()).status).toBe('settled');
  });

  it('an admin answers it too, and nobody else sees or touches it', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    const id = (await post(maya, [charge])).body.data.payment.id;
    const refused = [
      [stranger, 'get', `/api/mentor/absence-credits/payments/${id}/proof?clanId=${clan.id}`],
      [stranger, 'post', `/api/mentor/absence-credits/payments/${id}/confirm`, { clanId: clan.id }],
      [stranger, 'put', '/api/mentor/absence-credits/payment-details', { clanId: clan.id, accounts: [ACCOUNT] }],
      [omar, 'get', `/api/mentee/absence-credits/payments/${id}/proof`],
      [omar, 'delete', `/api/mentee/absence-credits/payments/${id}`],
      [omar, 'post', `/api/mentor/absence-credits/payments/${id}/confirm`, { clanId: clan.id }],
      [mentor, 'post', `/api/admin/absence-credits/clans/${clan.id}/people/${maya.id}/payments/${id}/confirm`, {}],
    ];
    for (const [user, method, url, data] of refused) expect([403, 404]).toContain((await request(app)[method](url).set(as(user)).send(data)).status);
    // Their own clan's id does not open another clan's payment.
    const atlas = await models.Clan.findOne({ where: { name: 'Atlas' } });
    expect((await request(app).get(`/api/mentor/absence-credits/payments/${id}/proof?clanId=${atlas.id}`).set(as(stranger))).status).toBe(404);
    expect((await charge.reload()).status).toBe('open');

    const base = `/api/admin/absence-credits/clans/${clan.id}/people/${maya.id}/payments/${id}`;
    expect((await request(app).get(`${base}/proof`).set(as(admin))).status).toBe(200);
    expect((await request(app).post(`${base}/reject`).set(as(admin)).send({})).status).toBe(400);
    const done = await request(app).post(`${base}/confirm`).set(as(admin)).send({});
    expect(done.body.data).toMatchObject({ person: { owed: {} }, waitingPayment: null });
  });

  it('refuses a file that is not a picture, and bad account details', async () => {
    const { charge } = await fine(maya, '2026-10-10');
    expect((await post(maya, [charge], {}, Buffer.from('not a picture'))).status).toBe(400);
    const save = (accounts) => request(app).put('/api/mentor/absence-credits/payment-details').set(as(mentor)).send({ clanId: clan.id, accounts });
    expect((await save([{ ...ACCOUNT, accountNumber: '<b>1234</b>' }])).status).toBe(400);
    expect((await save([ACCOUNT, ACCOUNT, ACCOUNT, ACCOUNT])).status).toBe(400);
  });
});
