'use strict';

/**
 * Resetting somebody's two-step verification, and the email codes that stand
 * in for their authenticator app afterwards.
 *
 * Who may reset: Pathment platform support (any account, platform console) and
 * a workspace admin (only an account that belongs to their workspace alone; see
 * adminService.resetUserTwoFactor). Both land here, so a reset is the same
 * thing whoever presses the button:
 *
 *   1. the authenticator link and backup codes stop working;
 *   2. the account is signed out everywhere (web, mobile, live sockets), so no
 *      session from before the reset survives it;
 *   3. its owner is emailed at once, saying who reset it and when — if it was
 *      not them, they know straight away;
 *   4. the account does NOT drop to password-only: `two_factor_method` becomes
 *      'email', and every sign-in asks for a 6-digit code sent to the account's
 *      own address, typed into the same 2FA screen web and mobile already show.
 *      It stays that way until the owner sets up an app again.
 *
 * Why an emailed code is an honest second step: whoever controls the inbox can
 * already reset the password, so this asks for nothing weaker than what
 * already exists, while a stolen password alone still gets nobody in.
 */

const crypto = require('crypto');
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { NotFoundError, ValidationError, AuthenticationError } = require('../utils/errors/errorTypes');
const { renderEmail, plainText } = require('../utils/emailTemplate');

const SKIP = { skipOrganizationScope: true };
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// At most this many codes per account in the window: a sign-in form must not
// become a way to flood somebody's inbox.
const SEND_LIMIT = 5;
const SEND_WINDOW_MS = 15 * 60 * 1000;

const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const hashCode = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}`).digest('hex');

class TwoFactorResetService {
  /** True when this account proves its second step by emailed code. */
  usesEmailCodes(user) {
    return Boolean(user?.twoFactorEnabled && user.twoFactorMethod === 'email');
  }

  /**
   * Reset an account's 2FA. Authorization is the caller's job; this does the
   * reset, the sign-out, the email and the audit record.
   *
   * @param {string} userId
   * @param {{ actor: object, via: 'platform'|'workspace', reason?: string, workspaceName?: string }} opts
   */
  async reset(userId, { actor, via, reason = null, workspaceName = null } = {}) {
    const user = await models.User.findByPk(userId, SKIP);
    if (!user) throw new NotFoundError('Account not found');
    if (!user.twoFactorEnabled) throw new ValidationError('Two-step verification is not turned on for this account');

    let revoked = 0;
    await sequelize.transaction(async (transaction) => {
      // The row stays (user_id is unique; setup reuses it), but nothing on it
      // verifies any more: verify2FAToken only reads a verified row.
      const app = await models.TwoFactorAuth.findOne({ where: { userId }, transaction });
      if (app) {
        app.isVerified = false;
        app.enabledAt = null;
        app.temporarySecret = null;
        app.backupCodes = [];
        await app.save({ transaction });
      }
      await user.update({ twoFactorEnabled: true, twoFactorMethod: 'email' }, { transaction, ...SKIP });
      await models.TwoFactorEmailCode.update(
        { usedAt: new Date() },
        { where: { userId, usedAt: null }, transaction },
      );
      [revoked] = await models.RefreshToken.update(
        { revokedAt: new Date(), revokedReason: 'two_factor_reset' },
        { where: { userId, revokedAt: null }, transaction },
      );
      await models.UserSession.update({ isActive: false }, { where: { userId, isActive: true }, transaction, ...SKIP }).catch(() => {});
    });

    // Live connections go too, so an open tab cannot keep acting after a reset.
    require('./platformUserService')._disconnectEverywhere(userId).catch(() => {});

    const by = via === 'platform'
      ? 'Pathment support'
      : `an admin of ${workspaceName || 'your workspace'}`;
    await this._sendResetNotice(user, by).catch((error) => {
      console.warn('2FA reset notice failed:', error.message);
    });

    const record = {
      targetEmail: user.email,
      via,
      reason: reason || null,
      revokedSessions: revoked,
    };
    if (via === 'platform') {
      const platformAudit = require('./platformAuditService');
      await platformAudit.record({
        action: 'PLATFORM_ACCOUNT_2FA_RESET', targetType: 'User', targetId: user.email,
        newValues: { method: 'email', revokedSessions: revoked }, reason, actor,
      });
    } else {
      const { createAuditLog } = require('../utils/auditContext');
      await createAuditLog({
        userId: actor?.id || null,
        action: 'USER_2FA_RESET',
        entityType: 'User',
        entityId: user.id,
        newValues: record,
      }).catch(() => {});
    }

    return { reset: true, method: 'email', signedOutSessions: revoked };
  }

  /**
   * Email a fresh sign-in code. Earlier unused codes are spent first, so the
   * newest email is the only one that works. Quietly declines past the send
   * limit (the code already sent still works).
   */
  async sendCode(user, { ip = null } = {}) {
    const recent = await models.TwoFactorEmailCode.count({
      where: { userId: user.id, createdAt: { [Op.gt]: new Date(Date.now() - SEND_WINDOW_MS) } },
    });
    if (recent >= SEND_LIMIT) return { sent: false, throttled: true };

    await models.TwoFactorEmailCode.update({ usedAt: new Date() }, { where: { userId: user.id, usedAt: null } });
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await models.TwoFactorEmailCode.create({
      userId: user.id,
      codeHash: hashCode(user.id, code),
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      requestedIp: ip,
    });
    await this._sendCodeEmail(user, code);
    return { sent: true };
  }

  /** Spend an emailed code. Throws the same error a wrong app code does. */
  async verifyCode(userId, code) {
    const row = await models.TwoFactorEmailCode.findOne({
      where: { userId, usedAt: null, expiresAt: { [Op.gt]: new Date() } },
      order: [['createdAt', 'DESC']],
    });
    if (!row) throw new AuthenticationError('That code has expired. Sign in again and we will email you a new one.');

    const given = Buffer.from(hashCode(userId, String(code || '').trim()));
    const stored = Buffer.from(row.codeHash);
    const ok = given.length === stored.length && crypto.timingSafeEqual(given, stored);
    if (!ok) {
      row.attempts += 1;
      if (row.attempts >= MAX_ATTEMPTS) row.usedAt = new Date();
      await row.save();
      throw new AuthenticationError(row.usedAt
        ? 'Too many wrong codes. Sign in again and we will email you a new one.'
        : 'Invalid 2FA token');
    }
    row.usedAt = new Date();
    await row.save();
    return { success: true, type: 'email' };
  }

  async _sendCodeEmail(user, code) {
    const emailService = require('./emailService');
    const heading = 'Your sign-in code';
    return emailService.sendEmail({
      to: user.email,
      recipientId: user.id,
      emailType: 'login_code',
      subject: `${code} is your Pathment sign-in code`,
      text: plainText({
        heading,
        bodyText: `Hi ${user.firstName || 'there'}, your Pathment sign-in code is ${code}. It works once and expires in 10 minutes. If you are not signing in right now, someone has your password: change it.`,
      }),
      html: renderEmail({
        heading,
        bodyHtml: `<p style="margin:0 0 14px;">Hi ${escHtml(user.firstName || 'there')}, enter this code on the two-step verification screen:</p>`
          + `<p style="margin:0 0 14px;font-size:28px;font-weight:700;letter-spacing:6px;">${code}</p>`,
        preheader: `${code} is your Pathment sign-in code`,
        footerNote: 'This code works once and expires in 10 minutes. Not signing in right now? Someone has your password: change it from the sign-in page (Forgot password).',
      }),
    });
  }

  async _sendResetNotice(user, by) {
    const emailService = require('./emailService');
    const heading = 'Your two-step verification was reset';
    const when = new Date().toUTCString();
    const body = `Hi ${user.firstName || 'there'}, ${by} reset two-step verification on your Pathment account on ${when}. `
      + 'You have been signed out everywhere. From now on, when you sign in we will email you a 6-digit code to type in, until you set up an authenticator app again in your account settings (Security).';
    return emailService.sendEmail({
      to: user.email,
      recipientId: user.id,
      emailType: 'two_factor',
      subject: 'Your Pathment two-step verification was reset',
      text: plainText({ heading, bodyText: `${body} If you did not ask for this, reply to this email or contact your workspace admin right away.` }),
      html: renderEmail({
        heading,
        bodyHtml: `<p style="margin:0 0 14px;">${escHtml(body)}</p>`,
        preheader: 'You have been signed out; sign-in codes now come by email',
        footerNote: 'Did not ask for this? Reply to this email or contact your workspace admin right away.',
      }),
    });
  }
}

module.exports = new TwoFactorResetService();
