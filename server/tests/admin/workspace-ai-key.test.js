'use strict';

/**
 * Whose key runs the work.
 *
 * Bring-your-own-key is a real rule for a mentor's own AI: their cohort
 * summary, their feedback drafts, their RAG. It was enforced by role, so a
 * mentor holding `program_admin` — somebody the product calls an admin and
 * who is permission-checked as one at the route — was refused the workspace
 * key and told to "check Settings → AI Connections", a page where they can
 * only add a personal key and which does not fix it.
 *
 * The rule is about the WORK, not the job title. An operation that an admin
 * is authorised to run asks for the workspace key explicitly (`orgKey`);
 * everything a mentor runs for themselves still needs their own.
 */

const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const aiConnections = require('../../src/services/aiConnectionService');
// The real one: the suite mocks groqService globally, and the message a
// caller gets when no key resolves is exactly what is under test here.
const groqService = jest.requireActual('../../src/services/groqService');

let orgAdmin;
let programAdmin;
let plainMentor;

/** A workspace key: owned by nobody in particular, set up by an admin. */
const workspaceKey = () => aiConnections.create({
  provider: 'groq', label: 'Workspace', model: 'llama-3.3-70b-versatile', key: 'sk-workspace-key',
}, orgAdmin);

/** Somebody's own key, which is what bring-your-own-key means. */
const personalKey = (user, provider = 'openai') => aiConnections.create({
  provider, label: 'Mine', model: 'gpt-4o-mini', key: 'sk-personal-key',
}, user);

beforeEach(async () => {
  await seed.cleanDb();
  orgAdmin = await seed.createAdmin();
  programAdmin = await seed.createMentor({ email: 'scoped@test.com' });
  plainMentor = await seed.createMentor({ email: 'plain@test.com' });
  const program = await seed.createProgram({ createdBy: orgAdmin.id, name: 'Fellowship' });
  await models.RoleAssignment.create({
    userId: programAdmin.id, role: 'program_admin', scopeType: 'program', scopeId: program.id,
  });
});

describe('an admin-scoped run', () => {
  it('lets a program admin use the workspace key', async () => {
    await workspaceKey();

    const cfg = await aiConnections.resolveActiveConfig('assessment', programAdmin.id, { orgKey: true });

    expect(cfg).toBeTruthy();
    expect(cfg.provider).toBe('groq');
  });

  it('still refuses when the workspace has no key, and says whose job that is', async () => {
    // No connection and no platform default either, so nothing can resolve.
    const config = require('../../src/config');
    const envKey = config.ai.apiKey;
    config.ai.apiKey = null;
    try {
      await expect(groqService.generateText({
        prompt: 'score this', feature: 'assessment', userId: programAdmin.id, orgKey: true,
      })).rejects.toThrow(/workspace/i);
    } finally { config.ai.apiKey = envKey; }
  });

  it("tells a mentor it is their own key that is missing, not the workspace's", async () => {
    const config = require('../../src/config');
    const envKey = config.ai.apiKey;
    config.ai.apiKey = null;
    try {
      await expect(groqService.generateText({
        prompt: 'summarise', feature: 'summary', userId: plainMentor.id,
      })).rejects.toThrow(/no AI key of your own/i);
    } finally { config.ai.apiKey = envKey; }
  });
});

describe("a mentor's own run", () => {
  it('is still bring-your-own-key: no personal key, no workspace key', async () => {
    await workspaceKey();

    const cfg = await aiConnections.resolveActiveConfig('summary', plainMentor.id);

    expect(cfg).toBeNull();
  });

  it('uses their own key when they have one', async () => {
    await workspaceKey();
    await personalKey(plainMentor);

    const cfg = await aiConnections.resolveActiveConfig('summary', plainMentor.id);

    expect(cfg.provider).toBe('openai');
  });

  it('prefers their own key even on an admin-scoped run', async () => {
    await workspaceKey();
    await personalKey(programAdmin);

    const cfg = await aiConnections.resolveActiveConfig('assessment', programAdmin.id, { orgKey: true });

    expect(cfg.provider).toBe('openai');
  });
});
