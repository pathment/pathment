'use strict';

/**
 * Merging standing clans into one: the mentees move, and so does everything a
 * mentee or their mentor would look for afterwards — the work, what was handed
 * in (attachments included), roadmap progress and the daily log — while the
 * old clan's finished record stays as it was and its unfinished originals stop
 * competing with the copies.
 */

const { sequelize, models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const clanMerge = require('../../src/services/clanMergeService');
const { cleanDb, createMentor, createMentee, createProgram } = require('../helpers/seed');

describe('merging standing clans into one', () => {
  let lead, mentorB, mentee, program, cohort, oldClan, target, roadmap, step1, step2;
  let cohortOriginal, doneCopy, liveTask, submission;

  beforeEach(async () => {
    await cleanDb();
    lead = await createMentor({ email: 'merge-lead@test.com' });
    mentorB = await createMentor({ email: 'merge-b@test.com' });
    mentee = await createMentee({ email: 'merge-mentee@test.com' });
    program = await createProgram({ createdBy: lead.id });

    cohort = await models.Clan.create({ programId: program.id, name: 'Old Cohort', kind: 'cohort', leadMentorId: mentorB.id, createdBy: mentorB.id });
    oldClan = await models.Clan.create({ programId: program.id, name: 'Old · Standing', kind: 'standing', leadMentorId: mentorB.id, createdBy: mentorB.id });
    target = await models.Clan.create({ programId: program.id, name: "Female's clan", kind: 'standing', leadMentorId: lead.id, createdBy: lead.id });
    await clanService.addMember(oldClan.id, { userId: mentorB.id, role: 'lead_mentor' });
    await clanService.addMember(target.id, { userId: lead.id, role: 'lead_mentor' });
    await clanService.addMember(oldClan.id, { userId: mentee.id, role: 'mentee' });

    roadmap = await models.Roadmap.create({ programId: program.id, name: 'R', createdBy: mentorB.id });
    step1 = await models.RoadmapTask.create({ roadmapId: roadmap.id, title: 'One', type: 'assignment', taskOrder: 1, description: 'd', difficulty: 'easy', deliverable: 'x' });
    step2 = await models.RoadmapTask.create({ roadmapId: roadmap.id, title: 'Two', type: 'assignment', taskOrder: 2, description: 'd', difficulty: 'easy', deliverable: 'x' });

    // Finished in the cohort, carried into the old standing clan already.
    cohortOriginal = await models.AssignedTask.create({
      menteeId: mentee.id, mentorId: mentorB.id, clanId: cohort.id, roadmapTaskId: step1.id,
      status: 'completed', assignedAt: new Date('2026-05-01'), completedAt: new Date('2026-05-05'), pointsAwarded: 20,
    }, { validate: false });
    doneCopy = await models.AssignedTask.create({
      menteeId: mentee.id, mentorId: mentorB.id, clanId: oldClan.id, roadmapTaskId: step1.id, continuedFromTaskId: cohortOriginal.id,
      status: 'completed', assignedAt: new Date('2026-05-01'), completedAt: new Date('2026-05-05'), pointsAwarded: 20,
    }, { validate: false });
    // Submitted in the old standing clan, waiting on a review, with a file.
    liveTask = await models.AssignedTask.create({
      menteeId: mentee.id, mentorId: mentorB.id, clanId: oldClan.id, roadmapTaskId: step2.id,
      status: 'submitted', assignedAt: new Date('2026-11-01'), submittedAt: new Date('2026-11-20'),
    }, { validate: false });
    submission = await models.TaskSubmission.create({
      assignedTaskId: liveTask.id, version: 1, submissionText: 'v1', status: 'pending', submittedAt: new Date('2026-11-20'),
    }, { validate: false });
    await models.TaskSubmissionFile.create({ submissionId: submission.id, fileName: 'a.pdf', fileUrl: 'https://files.test/a.pdf' });

    await models.RoadmapProgress.create({ roadmapId: roadmap.id, menteeId: mentee.id, clanId: oldClan.id, currentStep: 2, completed: false });
    await models.DailyLogEntry.create({ menteeId: mentee.id, dateKey: '2026-11-20', tasksDone: [liveTask.id], slotsDone: [], clanId: oldClan.id });
  });

  const run = (opts = {}) => clanMerge.merge({ fromClanIds: [oldClan.id], toClanId: target.id, ...opts });
  const inTarget = () => models.AssignedTask.findAll({ where: { clanId: target.id } });

  it('moves the mentee: in the new clan, out of the old one', async () => {
    const report = await run();
    expect(report.failed).toEqual([]);
    const seats = await models.ClanMembership.findAll({ where: { userId: mentee.id, role: 'mentee' } });
    expect(seats.find((s) => s.clanId === target.id).status).toBe('active');
    expect(seats.find((s) => s.clanId === oldClan.id).status).toBe('removed');
  });

  it('brings the work with its status, once per piece of work', async () => {
    await run();
    const copies = await inTarget();
    expect(copies).toHaveLength(2);
    expect(copies.find((c) => c.roadmapTaskId === step1.id).status).toBe('completed');
    expect(copies.find((c) => c.roadmapTaskId === step2.id).status).toBe('submitted');
  });

  it('moves only mentees: the old mentor stays out, the work goes to the new lead', async () => {
    const report = await run();
    expect(report.mentorsAdded).toBeUndefined();
    const seats = await models.ClanMembership.count({ where: { clanId: target.id, userId: mentorB.id } });
    expect(seats).toBe(0);
    const copies = await inTarget();
    expect(copies.length).toBeGreaterThan(0);
    for (const c of copies) expect(c.mentorId).toBe(lead.id);
  });

  it('brings the submission and its attachment', async () => {
    await run();
    const copy = (await inTarget()).find((c) => c.roadmapTaskId === step2.id);
    const [sub] = await models.TaskSubmission.findAll({ where: { assignedTaskId: copy.id } });
    const files = await models.TaskSubmissionFile.findAll({ where: { submissionId: sub.id } });
    expect(files.map((f) => f.fileUrl)).toEqual(['https://files.test/a.pdf']);
  });

  it('carries roadmap progress and the daily log, re-pointed onto the copies', async () => {
    await run();
    const progress = await models.RoadmapProgress.findOne({ where: { clanId: target.id, menteeId: mentee.id } });
    expect(progress.currentStep).toBe(2);
    const copy = (await inTarget()).find((c) => c.roadmapTaskId === step2.id);
    const day = await models.DailyLogEntry.findOne({ where: { clanId: target.id, menteeId: mentee.id } });
    expect(day.tasksDone).toEqual([copy.id]);
  });

  it('retires the unfinished original and leaves the finished record alone', async () => {
    await run();
    await liveTask.reload();
    await doneCopy.reload();
    await cohortOriginal.reload();
    expect(liveTask.status).toBe('cancelled');
    expect(liveTask.cancellationReason).toMatch(/Female's clan/);
    expect(doneCopy.status).toBe('completed');
    expect(cohortOriginal.status).toBe('completed');
  });

  describe('the email a moved mentee gets', () => {
    const orchestrator = require('../../src/services/notificationOrchestrator');
    const { NOTIFICATION_EVENTS } = require('../../src/config/notificationMatrix');
    const { DEFAULT_MOVE_REASON } = require('../../src/services/clanGroupChat');
    const sent = (key) => orchestrator.dispatch.mock.calls.map(([a]) => a).filter((a) => a.eventKey === key);
    beforeEach(() => orchestrator.dispatch.mockClear());

    it('says where, why and that their work came, with the WhatsApp group as the button', async () => {
      await target.update({ whatsappGroupLink: 'https://chat.whatsapp.com/Abc123' });
      await run();
      const [email] = sent(NOTIFICATION_EVENTS.CLAN_MOVED);
      expect(email.recipients).toEqual([{ userId: mentee.id }]);
      expect(email.payload.emailSubject).toBe("You have moved to Female's clan");
      expect(email.payload.emailActionUrl).toBe('https://chat.whatsapp.com/Abc123');
      expect(email.payload.emailPlainBody).toContain(DEFAULT_MOVE_REASON);
      expect(email.payload.emailPlainBody).toContain('from Old · Standing');
      expect(email.payload.emailPlainBody).toMatch(/Nothing you have done is lost/);
      // One email, not the plain group-chat invite as well.
      expect(sent(NOTIFICATION_EVENTS.CLAN_GROUP_CHAT)).toHaveLength(0);
    });

    it('carries the admin\'s own reason, and opens My clan when there is no group', async () => {
      await run({ message: 'We are combining two small clans.' });
      const [email] = sent(NOTIFICATION_EVENTS.CLAN_MOVED);
      expect(email.payload.emailPlainBody).toContain('Why: We are combining two small clans.');
      expect(email.payload.emailActionUrl).toBeUndefined();
      expect(email.payload.emailActionLabel).toBe('Open my clan');
    });

    it('writes the standard reason without em dashes', () => {
      expect(DEFAULT_MOVE_REASON).not.toMatch(/[\u2014\u2013]/);
    });

    it('a dry run emails nobody', async () => {
      await run({ dry: true });
      expect(sent(NOTIFICATION_EVENTS.CLAN_MOVED)).toHaveLength(0);
    });
  });

  it('is safe to run twice', async () => {
    await run();
    const second = await run();
    expect(second.mentees).toHaveLength(0); // nobody left in the old clan
    await expect(models.AssignedTask.count({ where: { clanId: target.id } })).resolves.toBe(2);
  });

  it('a dry run reports the move and keeps nothing', async () => {
    const report = await run({ dry: true });
    expect(report.mentees).toHaveLength(1);
    expect(report.mentees[0]).toMatchObject({ tasks: 2, files: 1, roadmaps: 1, logs: 1, cancelled: 1 });
    await expect(models.AssignedTask.count({ where: { clanId: target.id } })).resolves.toBe(0);
    await liveTask.reload();
    expect(liveTask.status).toBe('submitted');
    const seat = await models.ClanMembership.findOne({ where: { clanId: oldClan.id, userId: mentee.id, role: 'mentee' } });
    expect(seat.status).toBe('active');
    const team = await models.ClanMembership.count({ where: { clanId: target.id, userId: mentorB.id } });
    expect(team).toBe(0);
  });

  it('refuses a finished programme\'s clan, or an inactive one, as the target', async () => {
    await cohort.update({ frozenAt: new Date() });
    await expect(clanMerge.merge({ fromClanIds: [oldClan.id], toClanId: cohort.id })).rejects.toThrow(/read-only/);
    await target.update({ status: 'inactive' });
    await expect(clanMerge.merge({ fromClanIds: [oldClan.id], toClanId: target.id })).rejects.toThrow(/not active/);
  });

  it('copies out of a frozen cohort clan but leaves its record alone', async () => {
    await clanService.addMember(cohort.id, { userId: mentee.id, role: 'mentee' });
    await cohort.update({ frozenAt: new Date() });
    const report = await clanMerge.merge({ fromClanIds: [cohort.id], toClanId: target.id });
    expect(report.failed).toEqual([]);
    const seat = await models.ClanMembership.findOne({ where: { clanId: cohort.id, userId: mentee.id, role: 'mentee' } });
    expect(seat.status).toBe('active');
    await cohortOriginal.reload();
    expect(cohortOriginal.status).toBe('completed');
  });

  afterAll(() => sequelize.close?.());
});
