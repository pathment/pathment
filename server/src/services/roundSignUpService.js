'use strict';

/**
 * The people a selection round is waiting on: accepted through the intake that
 * feeds it, emailed an invitation, and not signed up yet.
 *
 * They cannot be in the round. A clan membership needs an account, and until
 * they create one they exist only as an accepted application and an email
 * address. `poolAutomationService.placeAcceptedForUser` puts them in the round
 * the moment they register, so nothing here places anybody: this is so the
 * round can SAY they are coming, instead of looking as if 166 accepted people
 * had gone missing.
 *
 * Read and resend only. Resending goes through
 * `applicationService.acceptApplication(…, { resend: true })`, the same path
 * the intake page's resend uses, so there is exactly one way an invitation is
 * rotated and re-mailed, and an expired one is replaced rather than refused.
 */

const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ValidationError } = require('../utils/errors/errorTypes');
const { isPoolClan } = require('../config/clanKinds');
const logger = require('../utils/logger');

/** Days left at which an invitation reads as "expiring soon". */
const EXPIRING_SOON_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One invitation's state, as the round shows it. */
function invitationState(invite, now = new Date()) {
  if (!invite) return 'not_sent';
  if (invite.usedAt) return 'used';
  if (invite.revokedAt) return 'revoked';
  const expiresAt = new Date(invite.expiresAt);
  if (expiresAt <= now) return 'expired';
  return expiresAt.getTime() - now.getTime() <= EXPIRING_SOON_DAYS * DAY_MS ? 'expiring_soon' : 'pending';
}

/** Expired and unsent first (they need someone), then soonest to expire. */
function byUrgency(a, b) {
  const rank = { expired: 0, revoked: 0, not_sent: 0, expiring_soon: 1, pending: 2, used: 3 };
  const diff = (rank[a.invitation.state] ?? 9) - (rank[b.invitation.state] ?? 9);
  if (diff) return diff;
  const at = (x) => (x.invitation.expiresAt ? new Date(x.invitation.expiresAt).getTime() : 0);
  return at(a) - at(b) || String(a.email).localeCompare(String(b.email));
}

class RoundSignUpService {
  async #round(clanId) {
    const clan = await models.Clan.findByPk(clanId, { attributes: ['id', 'kind', 'status', 'frozenAt'] });
    if (!clan) throw new NotFoundError('Selection round not found');
    if (!isPoolClan(clan)) throw new ValidationError('That clan is not a selection round');
    return clan;
  }

  /**
   * The accepted applications of this round's intake whose person has no
   * account yet, with their invitation. Two queries plus one account lookup,
   * whatever the number of people.
   */
  async #waiting(clanId) {
    const intakes = await models.Cohort.findAll({ where: { poolClanId: clanId }, attributes: ['id', 'name'] });
    if (!intakes.length) return { intake: null, people: [] };

    const applications = await models.Application.findAll({
      where: { cohortId: { [Op.in]: intakes.map((c) => c.id) }, status: 'accepted' },
      attributes: ['id', 'cohortId', 'email', 'firstName', 'lastName', 'level', 'userId', 'decidedAt', 'inviteId'],
      include: [{
        model: models.RegistrationInvite,
        as: 'invite',
        attributes: ['id', 'clanId', 'createdAt', 'expiresAt', 'usedAt', 'revokedAt'],
        required: false,
      }],
    });

    const emailOf = (app) => (app.email || '').trim().toLowerCase();
    const emails = [...new Set(applications.map(emailOf).filter(Boolean))];
    // An account is one identity across workspaces (see acceptApplication), so
    // somebody who has one anywhere is not "waiting to sign up": they sign in.
    const accounts = emails.length
      ? await models.User.findAll({ where: { email: { [Op.in]: emails } }, attributes: ['email'], raw: true })
      : [];
    const hasAccount = new Set(accounts.map((u) => String(u.email).trim().toLowerCase()));

    const now = new Date();
    const people = applications
      .filter((app) => !app.userId && !hasAccount.has(emailOf(app)))
      // Accepted straight into another clan: they are not coming to this round.
      .filter((app) => !app.invite?.clanId || app.invite.clanId === clanId)
      .map((app) => {
        const state = invitationState(app.invite, now);
        return {
          applicationId: app.id,
          firstName: app.firstName || '',
          lastName: app.lastName || '',
          email: emailOf(app),
          level: app.level || null,
          acceptedAt: app.decidedAt || null,
          invitation: {
            state,
            sentAt: app.invite?.createdAt || null,
            expiresAt: app.invite?.expiresAt || null,
            daysLeft: app.invite?.expiresAt && ['pending', 'expiring_soon'].includes(state)
              ? Math.max(0, Math.ceil((new Date(app.invite.expiresAt).getTime() - now.getTime()) / DAY_MS))
              : null,
          },
        };
      })
      .sort(byUrgency);

    return { intake: intakes[0] ? { id: intakes[0].id, name: intakes[0].name } : null, people };
  }

  /** The counts the round's banner needs. */
  summarize(people) {
    const count = (states) => people.filter((p) => states.includes(p.invitation.state)).length;
    return {
      total: people.length,
      pending: count(['pending']),
      expiringSoon: count(['expiring_soon']),
      needsResend: count(['expired', 'revoked', 'not_sent']),
      nextExpiry: people
        .filter((p) => ['pending', 'expiring_soon'].includes(p.invitation.state))
        .map((p) => p.invitation.expiresAt)
        .sort((a, b) => new Date(a) - new Date(b))[0] || null,
    };
  }

  /** Just the counts, for the round's detail and its banner. */
  async summary(clanId) {
    const { people } = await this.#waiting(clanId);
    return this.summarize(people);
  }

  /** Everyone the round is waiting on, most urgent first. */
  async list(clanId) {
    await this.#round(clanId);
    const { intake, people } = await this.#waiting(clanId);
    return { intake, summary: this.summarize(people), people };
  }

  /**
   * Send the invitation again to some of them, or to all of them.
   *
   * Only ever to people this round is actually waiting on: an id that is not
   * one (another intake's applicant, somebody who has signed up since) is
   * reported back as skipped, never mailed.
   */
  async resend(clanId, { applicationIds = null } = {}, actor) {
    const clan = await this.#round(clanId);
    if (clan.status === 'archived' || clan.frozenAt) {
      throw new ValidationError('This round is closed, so its invitations cannot be sent again');
    }
    const { people } = await this.#waiting(clanId);
    const waitingIds = new Set(people.map((p) => p.applicationId));
    const asked = Array.isArray(applicationIds) && applicationIds.length ? [...new Set(applicationIds)] : [...waitingIds];

    const applicationService = require('./applicationService');
    const sent = [];
    const skipped = [];
    const failed = [];
    for (const applicationId of asked) {
      if (!waitingIds.has(applicationId)) { skipped.push({ applicationId, reason: 'not_waiting' }); continue; }
      try {
        // eslint-disable-next-line no-await-in-loop
        await applicationService.acceptApplication(applicationId, { resend: true }, actor.id);
        sent.push(applicationId);
      } catch (error) {
        logger.warn('[round-sign-up] resend failed', { applicationId, message: error.message });
        // A typed error is written for people; anything else stays in the log.
        failed.push({ applicationId, reason: error.code ? error.message : 'Could not send the invitation' });
      }
    }
    return { sent: sent.length, skipped, failed };
  }
}

const service = new RoundSignUpService();
service.invitationState = invitationState;
service.EXPIRING_SOON_DAYS = EXPIRING_SOON_DAYS;
module.exports = service;
