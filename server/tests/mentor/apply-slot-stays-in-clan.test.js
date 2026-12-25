'use strict';

/**
 * A mentor who leads two clans, with the same template in both, has the same
 * block id in every schedule. "Apply to all" and "Activate now" matched on that
 * id and on who assigned the schedule, never on the clan, so filling a block
 * for one clan gave its work to the other clan's mentees too.
 */

const request = require('supertest');
const app = require('../../src/index');
const { models } = require('../../src/db');
const templates = require('../../src/services/scheduleTemplateService');
const board = require('../../src/services/scheduleBoardService');
const cohortService = require('../../src/services/cohortService');
const { cleanDb, createAdmin, createMentor, createMentee, createProgram, createClan, authHeader } = require('../helpers/seed');

const SLOT = 'standup';
let mentor, affan, usman, one, two;

const give = (mentee, clanId) => models.MenteeSchedule.create({
  menteeId: mentee.id, clanId, assignedBy: mentor.id,
  schedule: [{ id: SLOT, label: 'Standup', time: '09:00', days: 'everyday', kind: 'empty' }],
});

beforeEach(async () => {
  await cleanDb();
  const admin = await createAdmin({ email: 'stay-admin@test.com' });
  mentor = await createMentor({ email: 'stay-mentor@test.com' });
  affan = await createMentee({ email: 'stay-affan@test.com' });
  usman = await createMentee({ email: 'stay-usman@test.com' });
  const program = await createProgram({ createdBy: admin.id });
  one = await createClan({ programId: program.id, leadMentor: mentor, mentees: [affan], name: 'One' });
  two = await createClan({ programId: program.id, leadMentor: mentor, mentees: [usman], name: 'Two' });
});

const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000);
const repeat = () => ({
  kind: 'recurring',
  recurring: {
    title: 'Demo prep', type: 'discussion', daysOfWeek: [tomorrow().getUTCDay()], timeLocal: '09:00', timezone: 'UTC',
  },
});
const kindOf = async (mentee, clan) => (await models.MenteeSchedule.findOne({ where: { menteeId: mentee.id, clanId: clan.id } })).schedule[0].kind;
const tasksOf = (mentee) => models.AssignedTask.count({ where: { menteeId: mentee.id } });

it('fills and activates a block for the open clan only', async () => {
  await give(affan, one.id);
  await give(usman, two.id);
  const post = (path, body) => request(app).post(`/api/schedules/slot/${SLOT}/${path}`)
    .set('Authorization', authHeader(mentor)).set('X-Active-Portal', 'mentor').set('X-Active-Clan', two.id).send(body);

  const applied = await post('apply-all', repeat());
  expect(applied.status).toBe(200);
  expect(applied.body.data.applied).toBe(1);
  expect(await kindOf(affan, one)).toBe('empty');

  const activated = await post('activate', {});
  expect(activated.body.data.appliedMentees).toBe(1);
  expect(await tasksOf(usman)).toBe(1);
  expect(await tasksOf(affan)).toBe(0);
});

it('activates in the open clan only, when both clans already run the block', async () => {
  await give(affan, one.id);
  await give(usman, two.id);
  await templates.applySlotToAll(mentor.id, SLOT, repeat());
  await templates.activateSlot(mentor.id, SLOT, null, { clanId: two.id });
  expect(await tasksOf(usman)).toBe(1);
  expect(await tasksOf(affan)).toBe(0);
});

it('changes only the open clan for a mentee who is in both', async () => {
  await models.ClanMembership.create({ organizationId: two.organizationId, clanId: two.id, userId: affan.id, role: 'mentee', status: 'active' });
  await give(affan, one.id);
  await give(affan, two.id);
  const result = await templates.applySlotToAll(mentor.id, SLOT, repeat(), [affan.id], { clanId: two.id });
  expect(result.applied).toBe(1);
  expect(await kindOf(affan, one)).toBe('empty');
  expect(await kindOf(affan, two)).toBe('recurring');
});

it('keeps an old schedule with no clan in the only clan its mentee has', async () => {
  await give(affan, null);
  expect((await templates.applySlotToAll(mentor.id, SLOT, { kind: 'empty' }, null, { clanId: two.id })).applied).toBe(0);
  expect((await templates.applySlotToAll(mentor.id, SLOT, { kind: 'empty' }, null, { clanId: one.id })).applied).toBe(1);
});

it('reaches nobody when the list of mentees is empty', async () => {
  await give(affan, one.id);
  expect((await templates.applySlotToAll(mentor.id, SLOT, repeat(), [])).applied).toBe(0);
  await templates.applySlotToAll(mentor.id, SLOT, repeat());
  expect((await templates.activateSlot(mentor.id, SLOT, [])).appliedMentees).toBe(0);
});

it('still reaches every clan when no clan is open', async () => {
  await give(affan, one.id);
  await give(usman, two.id);
  expect((await templates.applySlotToAll(mentor.id, SLOT, repeat())).applied).toBe(2);
});

it('says which work on the profile the mentee added themselves', async () => {
  await give(affan, one.id);
  await board.addItem(affan.id, SLOT, { title: 'Buy milk', kind: 'personal' }, affan, one.id);
  await board.addItem(affan.id, SLOT, { title: 'Ship the PR', kind: 'review' }, mentor, one.id);
  const { tasksByStatus } = await cohortService.getMenteeDetail(affan.id, { clanId: one.id });
  const source = Object.fromEntries(tasksByStatus.assigned.map((t) => [t.title, t.source]));
  expect(source).toEqual({ 'Buy milk': 'Added by the mentee', 'Ship the PR': null });
});
