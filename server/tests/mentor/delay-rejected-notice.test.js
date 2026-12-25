'use strict';

/**
 * Rejecting a delay removes it, and used to say nothing: the mentee's request
 * simply vanished from their progress page, with no word that somebody had
 * looked at it. They are told now.
 */

const { models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const frictionService = require('../../src/services/frictionService');
const orchestrator = require('../../src/services/notificationOrchestrator');
const { NOTIFICATION_EVENTS } = require('../../src/config/notificationMatrix');
const { cleanDb, createMentor, createMentee, createProgram } = require('../helpers/seed');

let lead, outsider, mentee, clan;

beforeEach(async () => {
  await cleanDb();
  lead = await createMentor({ email: 'dr-lead@test.com' });
  outsider = await createMentor({ email: 'dr-outsider@test.com' });
  mentee = await createMentee({ email: 'dr-mentee@test.com' });
  const program = await createProgram({ createdBy: lead.id });
  clan = await models.Clan.create({ programId: program.id, name: 'Clan', leadMentorId: lead.id, createdBy: lead.id });
  await clanService.addMember(clan.id, { userId: lead.id, role: 'lead_mentor' });
  await clanService.addMember(clan.id, { userId: mentee.id, role: 'mentee' });
  orchestrator.dispatch.mockClear();
});

const logDelay = (over = {}) => models.DelayEvent.create({
  menteeId: mentee.id, clanId: clan.id, reason: 'Power was out', kind: 'electricity', days: 3, createdBy: mentee.id, ...over,
});

const notices = () => orchestrator.dispatch.mock.calls.map(([call]) => call)
  .filter((call) => call.eventKey === NOTIFICATION_EVENTS.DELAY_REJECTED);

it('tells the mentee their delay was rejected, and which one', async () => {
  const delay = await logDelay();
  await frictionService.rejectDelay(delay.id, lead);

  expect(await models.DelayEvent.findByPk(delay.id)).toBeNull();
  expect(notices()).toHaveLength(1);
  const [{ recipients, payload }] = notices();
  expect(recipients).toEqual([{ userId: mentee.id }]);
  expect(payload.message).toContain('Power was out');
  expect(payload).toMatchObject({ actionUrl: '/mentee/progress', relatedEntityId: delay.id, clanId: clan.id });
});

it('shortens a long reason', async () => {
  const delay = await logDelay({ reason: 'x'.repeat(2000) });
  await frictionService.rejectDelay(delay.id, lead);
  expect(notices()[0].payload.message.length).toBeLessThan(250);
});

it('still rejects when the notice cannot be sent', async () => {
  const delay = await logDelay();
  orchestrator.dispatch.mockRejectedValueOnce(new Error('down'));
  await expect(frictionService.rejectDelay(delay.id, lead)).resolves.toEqual({ deleted: true, id: delay.id });
  expect(await models.DelayEvent.findByPk(delay.id)).toBeNull();
});

it('says nothing when the delay was not rejected', async () => {
  const accepted = await logDelay({ accepted: true });
  await expect(frictionService.rejectDelay(accepted.id, lead)).rejects.toThrow(/already accepted/i);
  const pending = await logDelay();
  await expect(frictionService.rejectDelay(pending.id, outsider)).rejects.toThrow(/not authorized/i);
  expect(notices()).toHaveLength(0);
});
