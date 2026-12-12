'use strict';

/**
 * Resume undoes the pause where it is, whatever clan the screen had selected.
 *
 * A mentee active in a finished cohort and paused in its standing clan, both
 * led by the same mentor (Dec 2026, Mighty Scripts): the profile showed the
 * cohort seat as "active", so only Pause was offered; with "All clans"
 * selected, resume answered "clanId is required…". The mentee stayed paused —
 * and out of the mentor's list — with no way back.
 */
const { models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const pauses = require('../../src/services/mentorshipPauseService');
const { cleanDb, createMentor, createMentee, createProgram } = require('../helpers/seed');

describe('resume where paused', () => {
  let lead, mentee, cohort, standing;

  beforeEach(async () => {
    await cleanDb();
    lead = await createMentor({ email: 'lead@test.com' });
    mentee = await createMentee({ email: 'mentee@test.com' });
    const program = await createProgram({ createdBy: lead.id });
    cohort = await models.Clan.create({ programId: program.id, name: 'Cohort', leadMentorId: lead.id, createdBy: lead.id });
    standing = await models.Clan.create({ programId: program.id, name: 'Cohort · Standing', leadMentorId: lead.id, createdBy: lead.id });
    for (const clan of [cohort, standing]) {
      await clanService.addMember(clan.id, { userId: lead.id, role: 'lead_mentor' });
      await clanService.addMember(clan.id, { userId: mentee.id, role: 'mentee' });
    }
    await pauses.pause(lead, mentee.id, standing.id, null, 'mentor');
    await cohort.update({ frozenAt: new Date() });
  });

  const statusIn = async (clan) =>
    (await models.ClanMembership.findOne({ where: { clanId: clan.id, userId: mentee.id, role: 'mentee' } })).status;

  it('shows the mentee as paused, whichever clan is preferred', async () => {
    expect((await pauses.menteeState(lead, mentee.id)).paused).toBe(true);
    expect((await pauses.menteeState(lead, mentee.id, cohort.id)).clanId).toBe(standing.id);
  });

  it('resumes the standing clan with no clan named ("All clans")', async () => {
    await pauses.resume(lead, mentee.id, undefined);
    expect(await statusIn(standing)).toBe('active');
    expect(await statusIn(cohort)).toBe('active');
  });

  it('resumes the standing clan when the finished cohort is the one named', async () => {
    const out = await pauses.resume(lead, mentee.id, cohort.id);
    expect(out.clanId).toBe(standing.id);
    expect(await statusIn(standing)).toBe('active');
  });

  it('still refuses a mentor who does not run the clan', async () => {
    const outsider = await createMentor({ email: 'outsider@test.com' });
    await expect(pauses.resume(outsider, mentee.id, standing.id)).rejects.toThrow();
    expect(await statusIn(standing)).toBe('paused');
  });
});
