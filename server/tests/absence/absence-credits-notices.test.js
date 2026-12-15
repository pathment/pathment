'use strict';

/**
 * What people are actually told. The other suites replace the notifier with a
 * stub, which hid that it drops a notice carrying the same id as an earlier one:
 * "payment undone" never reached anybody. This one uses the real notifier.
 */

jest.unmock('../../src/services/notificationOrchestrator');

const { randomUUID } = require('crypto');
const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const emailService = require('../../src/services/emailService');
const ledger = require('../../src/services/absenceCreditLedgerService');
const settings = require('../../src/services/absenceCreditSettingsService');
const access = require('../../src/services/absenceCreditAccessService');

let admin; let mentor; let maya; let clan;
const titles = async (user) => (await models.Notification.findAll({ where: { userId: user.id }, order: [['created_at', 'ASC']] })).map((n) => n.title);
const join = async (user, role = 'member') => {
  const organizationId = (await models.Organization.findOne()).id;
  const [row] = await models.OrganizationMembership.findOrCreate({ where: { userId: user.id, organizationId }, defaults: { role, status: 'active' } });
  await row.update({ role, status: 'active' });
};

beforeEach(async () => {
  process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED = 'true';
  await seed.cleanDb();
  admin = await seed.createAdmin();
  mentor = await seed.createMentor({ email: 'lead@test.com' });
  maya = await seed.createMentee({ email: 'maya@test.com', firstName: 'Maya' });
  await join(admin, 'owner'); await join(mentor); await join(maya);
  const program = await seed.createProgram({ createdBy: admin.id });
  clan = await seed.createClan({ programId: program.id, createdBy: admin.id, leadMentor: mentor, mentees: [maya], name: 'Harbor' });
  await clan.update({ countries: ['Pakistan'] });
  emailService.enqueue.mockClear();
});
afterEach(() => { delete process.env.EMAIL_NOTIFICATION_EMAILS_ENABLED; });

const entitle = async (on) => (await models.OrganizationSubscription.findOne()).update({ overrides: { features: { absenceCredits: on } } });

it('tells the mentee, in the app and by email, about a payment, its undoing and paying again', async () => {
  await entitle(true);
  await settings.enable(clan.id, mentor);
  const start = new Date('2026-10-05T08:00:00Z');
  await models.AbsenceCreditSetting.update({ startedOn: '2026-10-05', activeSince: start, activeFromDate: '2026-10-05', freeCredits: 0 }, { where: { clanId: clan.id } });
  const session = await models.CohortReviewSession.create({ mentorId: mentor.id, clanId: clan.id, sessionDate: '2026-10-10', status: 'finished', finishedAt: new Date('2026-10-10T18:00:00Z') });
  await models.CohortReviewEntry.create({ sessionId: session.id, menteeId: maya.id, attendance: 'absent', status: 'pending' });
  await ledger.tick(new Date('2026-10-12T00:00:00Z'));

  const charge = await models.AbsenceCharge.findOne();
  const pay = () => ledger.settle({ clanId: clan.id, menteeId: maya.id, chargeIds: [charge.id], expectedMinor: 50000, method: 'cash', requestKey: randomUUID() }, mentor);
  const payment = await pay();
  await ledger.undoSettlement({ settlementId: payment.id, clanId: clan.id, menteeId: maya.id }, admin);
  await pay();

  const told = [
    'Harbor now uses absence credits',
    'Harbor: PKR 500 added for a missed review',
    'Harbor: payment of PKR 500 recorded',
    'Harbor: payment of PKR 500 undone',
    'Harbor: payment of PKR 500 recorded',
  ];
  expect(await titles(maya)).toEqual(told);
  const mails = emailService.enqueue.mock.calls.map(([mail]) => mail);
  expect(mails.map((m) => m.subject)).toEqual(told);
  expect(mails.every((m) => m.to === 'maya@test.com' && m.html.includes('/mentee/absence-credits'))).toBe(true);
  // The queue refuses a key it has seen, so every one has to be new.
  const keys = mails.map((m) => m.idempotencyKey).filter(Boolean);
  expect(new Set(keys).size).toBe(keys.length);
});

it('tells the mentor every step of the paid request, also after a no', async () => {
  const organization = await models.Organization.findOne();
  const organizationId = organization.id;
  await organization.update({ slug: 'acme' });
  await access.request(mentor);
  await access.decide(admin, false);
  await access.request(mentor);
  await access.decide(admin, true);
  await entitle(true);
  await access.entitlementChanged(organizationId);

  // The platform console has no workspace of its own, so the link has to name this one.
  const slug = (await models.Organization.findByPk(organizationId)).slug;
  expect(emailService.enqueue.mock.calls.at(-1)[0].html).toContain(`/w/${slug}/admin/absence-credits`);
  expect(await titles(mentor)).toEqual(['Absence credits: your admin said no', 'Absence credits: your admin said yes', 'Absence credits are ready']);
  expect(await titles(admin)).toEqual(['Absence credits requested', 'Absence credits requested', 'Absence credits are ready']);
});

it('writes the date a payment was made where the clan is, not in UTC', async () => {
  await entitle(true);
  await settings.enable(clan.id, mentor);
  await (await models.Organization.findOne()).update({ timezone: 'Asia/Karachi' });
  const payment = await models.AbsenceSettlement.create({ clanId: clan.id, clanName: 'Harbor', menteeId: maya.id, menteeName: 'Maya', amountMinor: 50000, currency: 'PKR', method: 'cash', requestKey: randomUUID(), recordedBy: mentor.id, items: [], createdAt: new Date('2026-12-15T20:51:00Z') });
  await ledger.undoSettlement({ settlementId: payment.id, clanId: clan.id, menteeId: maya.id }, admin);
  expect((await models.AbsenceEvent.findOne({ where: { type: 'payment_undone' } })).text).toContain('16 Dec 2026');
});
