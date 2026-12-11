'use strict';

/**
 * Resetting a locked-out member's two-step verification.
 *
 * A reset must never leave an account on a password alone: it signs the
 * account out everywhere, emails its owner, and from then on every sign-in
 * asks for a 6-digit code sent to the account's own address, answered at the
 * same /verify-2fa-login web and mobile already call. Setting up an app again
 * ends the email codes.
 *
 * Also: a wrong code is a clean 401, not the "UnauthorizedError is not a
 * constructor" 500 it used to be.
 */

const crypto = require('crypto');
const speakeasy = require('speakeasy');
const { models } = require('../../src/db');
const seed = require('../helpers/seed');
const emailService = require('../../src/services/emailService');
const authService = require('../../src/services/authService');
const securityService = require('../../src/services/securityService');
const twoFactorReset = require('../../src/services/twoFactorResetService');

let user;

async function withAppTwoFactor(u) {
  const { secret } = await securityService.setup2FA(u.id);
  await securityService.verify2FA(u.id, speakeasy.totp({ secret, encoding: 'base32' }));
  return secret;
}

beforeEach(async () => {
  await seed.cleanDb();
  jest.clearAllMocks();
  user = await seed.createMentee({ email: 'locked@test.com' });
  await withAppTwoFactor(user);
  await models.RefreshToken.create({
    userId: user.id, token: 'old-session', expiresAt: new Date(Date.now() + 86400000),
  }).catch(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('resetting two-step verification', () => {
  it('moves the account to email codes, signs it out and emails its owner', async () => {
    const out = await twoFactorReset.reset(user.id, { actor: null, via: 'platform', reason: 'Lost phone' });

    expect(out).toMatchObject({ reset: true, method: 'email' });
    const after = await models.User.findByPk(user.id);
    expect(after).toMatchObject({ twoFactorEnabled: true, twoFactorMethod: 'email' });
    expect(await models.RefreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    const app = await models.TwoFactorAuth.findOne({ where: { userId: user.id } });
    expect(app.isVerified).toBe(false);
    expect(emailService.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'locked@test.com', emailType: 'two_factor' }));
  });

  it('asks for an emailed code at sign-in, refuses a wrong one, and takes the right one once', async () => {
    await twoFactorReset.reset(user.id, { actor: null, via: 'platform' });
    jest.spyOn(crypto, 'randomInt').mockReturnValue(424242);

    const challenge = await authService.login('locked@test.com', 'Test@1234');
    expect(challenge).toMatchObject({ requiresTwoFactor: true, twoFactorMethod: 'email' });
    expect(emailService.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ emailType: 'login_code', subject: expect.stringContaining('424242') }));

    await expect(authService.verify2FADuringLogin(user.id, '000000')).rejects.toMatchObject({ statusCode: 401 });
    const ok = await authService.verify2FADuringLogin(user.id, '424242');
    expect(ok).toMatchObject({ twoFactorType: 'email', setUpTwoFactorApp: true });
    expect(ok.accessToken).toBeTruthy();
    // Spent: the same code does not work twice.
    await expect(authService.verify2FADuringLogin(user.id, '424242')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('kills a code after too many wrong guesses', async () => {
    await twoFactorReset.reset(user.id, { actor: null, via: 'platform' });
    jest.spyOn(crypto, 'randomInt').mockReturnValue(111111);
    await authService.login('locked@test.com', 'Test@1234');
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await expect(authService.verify2FADuringLogin(user.id, '999999')).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(authService.verify2FADuringLogin(user.id, '111111')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('ends the email codes when the owner sets up an app again', async () => {
    await twoFactorReset.reset(user.id, { actor: null, via: 'platform' });
    await withAppTwoFactor(user);
    const after = await models.User.findByPk(user.id);
    expect(after).toMatchObject({ twoFactorEnabled: true, twoFactorMethod: null });
    const challenge = await authService.login('locked@test.com', 'Test@1234');
    expect(challenge.twoFactorMethod).toBe('app');
  });

  it('answers a wrong app code with a 401, not a crash', async () => {
    await expect(authService.verify2FADuringLogin(user.id, '000000')).rejects.toMatchObject({ statusCode: 401 });
  });
});
