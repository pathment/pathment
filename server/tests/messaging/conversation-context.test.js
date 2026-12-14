'use strict';

/**
 * The inbox says where each person is, as the reader may see it.
 *
 * Against a real database: an unrestricted admin, an admin of one programme
 * and the mentee's own mentor each read the same mentee, who finished a cohort
 * in Full Stack, carries on in a standing clan there, and also learns in a
 * Qantara clan.
 */

const { models } = require('../../src/db');
const clanService = require('../../src/services/clanService');
const messagingService = require('../../src/services/messagingService');
const { runWithRequestContext, getRequestContext } = require('../../src/utils/auditContext');
const { cleanDb, createAdmin, createMentor, createMentee, createProgram } = require('../helpers/seed');

const inPortal = (role, fn) => runWithRequestContext({ ...getRequestContext(), portalRole: role }, fn);

const contextFor = async (viewer, role, counterpartId) => inPortal(role, async () => {
  const list = await messagingService.listConversations(viewer.id, { portal: { role, clanId: null } });
  return list.find((c) => c.participants.some((p) => p.id === counterpartId))?.context;
});

describe('a conversation\'s clan context', () => {
  let orgAdmin, programAdmin, mentor, mentee, loner, fullStack, qantara;

  beforeEach(async () => {
    await cleanDb();
    orgAdmin = await createAdmin({ email: 'org-admin@test.com' });
    programAdmin = await createMentor({ email: 'fs-admin@test.com' });
    mentor = await createMentor({ email: 'owls-mentor@test.com' });
    mentee = await createMentee({ email: 'sara@test.com' });
    loner = await createMentee({ email: 'no-clan@test.com' });

    fullStack = await createProgram({ createdBy: orgAdmin.id, name: 'Full Stack' });
    qantara = await createProgram({ createdBy: orgAdmin.id, name: 'Qantara' });
    await models.RoleAssignment.create({
      userId: programAdmin.id, role: 'program_admin', scopeType: 'program', scopeId: fullStack.id,
    });

    const cohort = await models.Clan.create({
      programId: fullStack.id, name: 'Alpha', createdBy: orgAdmin.id, frozenAt: new Date('2026-10-01'),
    });
    const owls = await models.Clan.create({
      programId: fullStack.id, name: 'Night Owls', kind: 'standing', leadMentorId: mentor.id, createdBy: orgAdmin.id,
    });
    const elsewhere = await models.Clan.create({ programId: qantara.id, name: 'Qantara One', createdBy: orgAdmin.id });

    await clanService.addMember(owls.id, { userId: mentor.id, role: 'lead_mentor' });
    for (const c of [cohort, owls, elsewhere]) await clanService.addMember(c.id, { userId: mentee.id, role: 'mentee' });

    for (const viewer of [orgAdmin, programAdmin, mentor]) {
      const conversation = await messagingService.createOrGetDirectConversation(mentee.id, viewer.id).catch(() => null)
        || await messagingService.createOrGetDirectConversation(viewer.id, mentee.id);
      await messagingService.sendMessage(mentee.id, { conversationId: conversation.id, messageText: 'hello' });
    }
    const lonely = await messagingService.createOrGetDirectConversation(orgAdmin.id, loner.id);
    await messagingService.sendMessage(orgAdmin.id, { conversationId: lonely.id, messageText: 'hi' });
  });

  it('an unrestricted admin sees the standing clan first and every other clan', async () => {
    const ctx = await contextFor(orgAdmin, 'admin', mentee.id);
    expect(ctx.clan).toMatchObject({ name: 'Night Owls', kind: 'standing', programName: 'Full Stack' });
    expect(ctx.others.map((c) => c.name).sort()).toEqual(['Alpha', 'Qantara One']);
  });

  it('an admin of one programme sees only that programme\'s clans', async () => {
    const ctx = await contextFor(programAdmin, 'admin', mentee.id);
    expect(ctx.clan.name).toBe('Night Owls');
    expect(ctx.others.map((c) => c.name)).toEqual(['Alpha']);
  });

  it('the mentor sees the clan they share, and nothing else', async () => {
    const ctx = await contextFor(mentor, 'mentor', mentee.id);
    expect(ctx.clan.name).toBe('Night Owls');
    expect(ctx.others).toEqual([]);
  });

  it('an admin is told when somebody has no clan', async () => {
    const ctx = await contextFor(orgAdmin, 'admin', loner.id);
    expect(ctx).toMatchObject({ state: 'none', scope: 'workspace' });
  });
});
