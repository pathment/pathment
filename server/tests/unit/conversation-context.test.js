'use strict';

/**
 * Where a direct message comes from: the clan a conversation's counterpart is
 * in, as the person reading may see it. The rule lives in
 * src/services/conversationContext.js and touches no database, so every case
 * the inbox shows is pinned here.
 */

const {
  buildConversationContexts,
  rankMemberships,
  isOpenPoolClan,
} = require('../../src/services/conversationContext');

const program = { id: 'p-fs', name: 'Full Stack 2026' };
const otherProgram = { id: 'p-q', name: 'Qantara' };

const clan = (id, overrides = {}) => ({
  id, name: id, kind: 'cohort', status: 'active', frozenAt: null, programId: program.id, program, ...overrides,
});
const member = (userId, c, overrides = {}) => ({
  userId, clanId: c.id, role: 'mentee', status: 'active', joinedAt: '2026-01-01', clan: c, ...overrides,
});

const ALPHA = clan('Alpha');
const ALPHA_FROZEN = clan('Alpha', { frozenAt: '2026-10-01' });
const NIGHT_OWLS = clan('Night Owls', { kind: 'standing' });
const ROUND_3 = clan('Round 3', { kind: 'pool' });
const OPEN_POOL = clan('Open pool', { kind: 'pool' });
const QANTARA = clan('Qantara Clan', { programId: otherProgram.id, program: otherProgram });

const everything = { unrestricted: true, programIds: null, clanIds: null };
const only = (...clans) => ({ unrestricted: false, programIds: [], clanIds: clans.map((c) => c.id) });

const contextOf = (memberships, { scope = everything, viewerIsAdmin = true, viewerId = 'viewer' } = {}) =>
  buildConversationContexts({ viewerId, counterpartIds: ['them'], memberships, scope, viewerIsAdmin }).get('them');

describe('the clan a conversation is about', () => {
  it('one clan: shows it with its programme', () => {
    const ctx = contextOf([member('them', ALPHA)]);
    expect(ctx.state).toBe('clan');
    expect(ctx.clan).toMatchObject({ name: 'Alpha', kind: 'cohort', programName: 'Full Stack 2026', finished: false });
    expect(ctx.others).toEqual([]);
  });

  it('a finished cohort and a standing clan: the standing clan leads, the cohort is kept as another', () => {
    const ctx = contextOf([member('them', ALPHA_FROZEN), member('them', NIGHT_OWLS)]);
    expect(ctx.clan).toMatchObject({ name: 'Night Owls', kind: 'standing' });
    expect(ctx.others).toHaveLength(1);
    expect(ctx.others[0]).toMatchObject({ name: 'Alpha', finished: true });
  });

  it('only the Open pool: says so', () => {
    const ctx = contextOf([member('them', OPEN_POOL)]);
    expect(ctx.clan).toMatchObject({ kind: 'pool', isOpenPool: true });
  });

  it('a selection round: a pool clan that is not the Open pool', () => {
    const ctx = contextOf([member('them', ROUND_3)]);
    expect(ctx.clan).toMatchObject({ name: 'Round 3', kind: 'pool', isOpenPool: false, programName: 'Full Stack 2026' });
  });

  it('a real clan always outranks the pool', () => {
    const ctx = contextOf([member('them', OPEN_POOL), member('them', ROUND_3), member('them', ALPHA_FROZEN)]);
    expect(ctx.clan.name).toBe('Alpha');
    expect(ctx.others.map((c) => c.name)).toEqual(['Round 3', 'Open pool']);
  });

  it('no clan: an unrestricted admin is told plainly', () => {
    expect(contextOf([])).toMatchObject({ state: 'none', scope: 'workspace', clan: null });
  });

  it('no clan in a programme-scoped admin\'s programmes: says only that', () => {
    const ctx = contextOf([member('them', QANTARA)], { scope: only(ALPHA) });
    expect(ctx).toMatchObject({ state: 'none', scope: 'programs', clan: null, others: [] });
  });

  it('a mentor or mentee viewer is never told "no clan"', () => {
    expect(contextOf([], { scope: only(ALPHA), viewerIsAdmin: false }).state).toBe('hidden');
  });

  it('a mentor sender: their mentoring seat leads over a clan they learn in', () => {
    const ctx = contextOf([
      member('them', NIGHT_OWLS, { role: 'mentee' }),
      member('them', ALPHA, { role: 'co_mentor' }),
    ]);
    expect(ctx.clan).toMatchObject({ name: 'Alpha', role: 'co_mentor' });
    expect(ctx.others[0]).toMatchObject({ name: 'Night Owls', role: 'mentee' });
  });

  it('prefers the clan the viewer shares with them', () => {
    const ctx = contextOf(
      [member('viewer', NIGHT_OWLS, { role: 'lead_mentor' }), member('them', ALPHA), member('them', NIGHT_OWLS)],
    );
    expect(ctx.clan.name).toBe('Night Owls');
  });

  it('active before paused', () => {
    const ctx = contextOf([member('them', ALPHA, { status: 'paused' }), member('them', NIGHT_OWLS)]);
    expect(ctx.clan.name).toBe('Night Owls');
    expect(ctx.others[0]).toMatchObject({ name: 'Alpha', paused: true });
  });
});

describe('who may see which clan', () => {
  it('a mentee sees only the clan they share, never a classmate\'s other clans', () => {
    const ctx = contextOf(
      [member('viewer', NIGHT_OWLS), member('them', NIGHT_OWLS), member('them', QANTARA)],
      { scope: only(NIGHT_OWLS), viewerIsAdmin: false },
    );
    expect(ctx.clan.name).toBe('Night Owls');
    expect(ctx.others).toEqual([]);
  });

  it('a programme-scoped admin never sees a clan from another programme', () => {
    const ctx = contextOf([member('them', ALPHA), member('them', QANTARA)], { scope: only(ALPHA) });
    expect(ctx.clan.name).toBe('Alpha');
    expect(JSON.stringify(ctx)).not.toContain('Qantara');
  });

  it('an unrestricted admin sees every clan', () => {
    const ctx = contextOf([member('them', ALPHA), member('them', QANTARA)]);
    expect([ctx.clan, ...ctx.others].map((c) => c.name).sort()).toEqual(['Alpha', 'Qantara Clan']);
  });

  it('builds every counterpart from one list of rows', () => {
    const contexts = buildConversationContexts({
      viewerId: 'viewer',
      counterpartIds: ['a', 'b', 'c'],
      memberships: [member('a', ALPHA), member('b', OPEN_POOL)],
      scope: everything,
      viewerIsAdmin: true,
    });
    expect(contexts.get('a').clan.name).toBe('Alpha');
    expect(contexts.get('b').clan.isOpenPool).toBe(true);
    expect(contexts.get('c').state).toBe('none');
  });
});

describe('helpers', () => {
  it('recognises the Open pool by name, only on a pool clan', () => {
    expect(isOpenPoolClan({ kind: 'pool', name: ' open Pool ' })).toBe(true);
    expect(isOpenPoolClan({ kind: 'standing', name: 'Open pool' })).toBe(false);
  });

  it('breaks a tie by the most recent join', () => {
    const older = member('them', clan('Old', { kind: 'standing' }), { joinedAt: '2025-01-01' });
    const newer = member('them', clan('New', { kind: 'standing' }), { joinedAt: '2026-06-01' });
    expect(rankMemberships([older, newer]).map((m) => m.clan.name)).toEqual(['New', 'Old']);
  });
});
