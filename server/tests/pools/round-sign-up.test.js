'use strict';

/**
 * A selection round says who it is waiting on: people accepted through its
 * intake who have not created an account, so cannot be members yet.
 *
 * 166 of UEIT's 204 accepted applicants were in exactly that state and the
 * round showed none of them, which read as people gone missing. Models are
 * mocked: this pins the rule and who may be re-mailed, not the SQL.
 */

const mockModels = {
  Clan: { findByPk: jest.fn() },
  Cohort: { findAll: jest.fn() },
  Application: { findAll: jest.fn() },
  User: { findAll: jest.fn() },
  RegistrationInvite: {},
};
const mockAccept = jest.fn();

jest.mock('../../src/db', () => ({ models: mockModels, sequelize: {} }));
jest.mock('../../src/services/applicationService', () => ({ acceptApplication: (...args) => mockAccept(...args) }));

const service = require('../../src/services/roundSignUpService');

const ROUND = 'round-1';
const day = 24 * 60 * 60 * 1000;
const inDays = (n) => new Date(Date.now() + n * day);
const invite = (overrides = {}) => ({
  id: 'inv', clanId: null, createdAt: inDays(-1), expiresAt: inDays(20), usedAt: null, revokedAt: null, ...overrides,
});
const application = (id, email, overrides = {}) => ({
  id, cohortId: 'intake', email, firstName: id, lastName: 'X', level: 'beginner', userId: null,
  decidedAt: inDays(-1), inviteId: 'inv', invite: invite(), ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockModels.Clan.findByPk.mockResolvedValue({ id: ROUND, kind: 'pool', status: 'active', frozenAt: null });
  mockModels.Cohort.findAll.mockResolvedValue([{ id: 'intake', name: 'UE IT Society BootCamp' }]);
  mockModels.User.findAll.mockResolvedValue([{ email: 'has-account@x.com' }]);
  mockModels.Application.findAll.mockResolvedValue([
    application('waiting', ' Waiting@X.com '),
    application('soon', 'soon@x.com', { invite: invite({ expiresAt: inDays(1) }) }),
    application('expired', 'expired@x.com', { invite: invite({ expiresAt: inDays(-2) }) }),
    application('signed-up', 'has-account@x.com'),
    application('linked', 'linked@x.com', { userId: 'u-1' }),
    application('other-clan', 'other@x.com', { invite: invite({ clanId: 'another-clan' }) }),
  ]);
});

describe('who a round is waiting on', () => {
  it('lists only accepted applicants with no account, most urgent first', async () => {
    const out = await service.list(ROUND);
    expect(out.people.map((p) => p.applicationId)).toEqual(['expired', 'soon', 'waiting']);
    expect(out.intake).toEqual({ id: 'intake', name: 'UE IT Society BootCamp' });
  });

  it('gives each invitation a state and the days left', async () => {
    const { people } = await service.list(ROUND);
    const by = Object.fromEntries(people.map((p) => [p.applicationId, p.invitation]));
    expect(by.expired).toMatchObject({ state: 'expired', daysLeft: null });
    expect(by.soon).toMatchObject({ state: 'expiring_soon', daysLeft: 1 });
    expect(by.waiting).toMatchObject({ state: 'pending', daysLeft: 20 });
    expect(people.find((p) => p.applicationId === 'waiting').email).toBe('waiting@x.com');
  });

  it('counts them for the banner', async () => {
    const { summary } = await service.list(ROUND);
    expect(summary).toMatchObject({ total: 3, pending: 1, expiringSoon: 1, needsResend: 1 });
    expect(new Date(summary.nextExpiry).getTime()).toBeLessThan(inDays(2).getTime());
  });

  it('is empty, not an error, for a round no intake feeds', async () => {
    mockModels.Cohort.findAll.mockResolvedValue([]);
    expect(await service.summary(ROUND)).toMatchObject({ total: 0 });
    expect(mockModels.Application.findAll).not.toHaveBeenCalled();
  });

  it('refuses a clan that is not a round', async () => {
    mockModels.Clan.findByPk.mockResolvedValue({ id: ROUND, kind: 'cohort' });
    await expect(service.list(ROUND)).rejects.toThrow('not a selection round');
  });
});

describe('sending the invitation again', () => {
  it('re-mails everyone waiting through the intake\'s own resend', async () => {
    const out = await service.resend(ROUND, {}, { id: 'admin' });
    expect(out.sent).toBe(3);
    expect(mockAccept).toHaveBeenCalledTimes(3);
    expect(mockAccept).toHaveBeenCalledWith('expired', { resend: true }, 'admin');
  });

  it('never mails somebody the round is not waiting on', async () => {
    const out = await service.resend(ROUND, { applicationIds: ['waiting', 'signed-up', 'other-clan'] }, { id: 'admin' });
    expect(out.sent).toBe(1);
    expect(out.skipped.map((s) => s.applicationId)).toEqual(['signed-up', 'other-clan']);
    expect(mockAccept).toHaveBeenCalledTimes(1);
  });

  it('reports a failure without stopping the rest, and keeps internals out of it', async () => {
    mockAccept.mockRejectedValueOnce(new Error('connection reset by peer'));
    const out = await service.resend(ROUND, {}, { id: 'admin' });
    expect(out.sent).toBe(2);
    expect(out.failed).toEqual([{ applicationId: 'expired', reason: 'Could not send the invitation' }]);
  });

  it('refuses on a closed round', async () => {
    mockModels.Clan.findByPk.mockResolvedValue({ id: ROUND, kind: 'pool', status: 'archived' });
    await expect(service.resend(ROUND, {}, { id: 'admin' })).rejects.toThrow('closed');
    expect(mockAccept).not.toHaveBeenCalled();
  });
});
