const { sequelize, models } = require('../db');
const { NotFoundError } = require('../utils/errors/errorTypes');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const { runWithRequestContext, createAuditLog } = require('../utils/auditContext');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { FEATURE } = require('../config/absenceCredits');
const ledger = require('./absenceCreditLedgerService');

const { fail, nameOf } = ledger.helpers;

/**
 * Whether a workspace may use absence credits. Nobody has to approve it: the
 * first mentor to turn a clan on switches the workspace on with it. An operator
 * can still take it away, and then no mentor can turn it back on.
 *
 * The workspace's feature override is the switch. The request row remembers who
 * turned it on and when, and that an operator ended it.
 */
class AbsenceCreditAccessService {
  async entitled() {
    return require('./organizationService').entitlement(requireWorkspaceId(), FEATURE);
  }

  async assertEntitled() {
    if (!await this.entitled()) throw fail('ABSENCE_CREDITS_NOT_ENABLED', 'Absence credits are not turned on for this workspace', 403);
  }

  /** 'active' in use, 'available' a mentor may turn it on, 'off' an operator took it away. */
  async status() {
    if (await this.entitled()) return { status: 'active' };
    return { status: await this._takenAway() ? 'off' : 'available' };
  }

  async _takenAway(transaction) {
    const [subscription, row] = await Promise.all([
      models.OrganizationSubscription.findOne({ attributes: ['id', 'overrides'], transaction }),
      models.AbsenceCreditRequest.findOne({ attributes: ['id', 'status'], transaction }),
    ]);
    return subscription?.overrides?.features?.[FEATURE] === false || row?.status === 'ended';
  }

  /** Change the one request row under a lock. `work` returns the new values, or null to leave it. */
  async _change(work) {
    const organizationId = requireWorkspaceId();
    return sequelize.transaction(async (transaction) => {
      // The workspace row is the lock: the request row may not exist yet.
      await models.Organization.findByPk(organizationId, { attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
      const row = await models.AbsenceCreditRequest.findOne({ transaction });
      const values = await work(row, transaction);
      if (!values) return { row, changed: false };
      const saved = row ? await row.update(values, { transaction }) : await models.AbsenceCreditRequest.create(values, { transaction });
      return { row: saved, changed: true };
    });
  }

  /** Switch the workspace on for the mentor turning on their clan. Safe to call when it already is. */
  async start(user, clan) {
    if (await this.entitled()) return;
    const { row, changed } = await this._change(async (current, transaction) => {
      if (await this._takenAway(transaction)) {
        throw fail('ABSENCE_CREDITS_OFF', 'Pathment turned absence credits off for this workspace. Contact Pathment to use them again.', 403);
      }
      const subscription = await models.OrganizationSubscription.findOne({ transaction, lock: transaction.LOCK.UPDATE });
      if (!subscription) throw new NotFoundError('Organization subscription not found');
      const overrides = subscription.overrides || {};
      // Two mentors at once: the second waited for the lock and finds it on.
      if (overrides.features?.[FEATURE] === true) return null;
      await subscription.update({ overrides: { ...overrides, features: { ...overrides.features, [FEATURE]: true } } }, { transaction });
      return { status: 'active', requestedBy: user.id, requestedAt: new Date(), confirmedBy: null, confirmedAt: null };
    });
    if (!changed) return;
    createAuditLog({ userId: user.id, action: 'ABSENCE_CREDITS_STARTED', entityType: 'AbsenceCreditRequest', entityId: row.id });
    const admins = await require('./workspaceRecipients').admins();
    await this._tell(admins.map((a) => a.id).filter((id) => id !== user.id), {
      title: 'Absence credits are in use',
      message: `${nameOf(user)} turned on absence credits for ${clan.name}. Any mentor can do this for their own clan. You can see every clan and set the highest fine.`,
      actionUrl: '/admin/absence-credits', actionLabel: 'Open absence credits',
    });
  }

  /**
   * Called after an operator changes a workspace's overrides. Safe to call when
   * nothing changed. `refused` is an explicit off: it equals what every plan says,
   * so the override itself is not kept and has to be remembered here.
   */
  async entitlementChanged(organizationId, { refused = false } = {}) {
    // The slug too: links in the emails are built from it, and without one they
    // would open the default workspace instead of this one.
    const organization = await models.Organization.findByPk(organizationId, { attributes: ['id', 'slug'] });
    if (!organization) return undefined;
    return runWithRequestContext({ organizationId, organizationSlug: organization.slug }, async () => {
      const on = await this.entitled();
      if (!on) {
        await ledger.disableAll();
        await this._change((row) => (row?.status === 'active' || (refused && row?.status !== 'ended')
          ? { status: 'ended', requestedAt: row?.requestedAt || new Date() } : null));
        return;
      }
      const { changed } = await this._change((current) => (current?.status === 'active' ? null : {
        status: 'active', requestedAt: new Date(), requestedBy: null,
      }));
      if (!changed) return;
      await this._tell((await require('./workspaceRecipients').admins()).map((a) => a.id), {
        title: 'Absence credits are ready', message: 'Mentors can now turn absence credits on for their clans. You can set the highest fine they may choose.',
        actionUrl: '/admin/absence-credits', actionLabel: 'Open absence credits',
      });
    });
  }

  /** Every workspace using it, newest first. For the platform console only. */
  async inUse() {
    const rows = await models.AbsenceCreditRequest.findAll({
      where: { status: 'active' }, skipOrganizationScope: true,
      include: [
        { model: models.Organization, as: 'organization', attributes: ['id', 'name', 'slug', 'status'] },
        { model: models.User, as: 'requester', attributes: ['id', 'firstName', 'lastName'] },
      ],
      order: [['requestedAt', 'DESC']],
    });
    return rows.map((r) => ({ organization: r.organization, startedBy: r.requester ? nameOf(r.requester) : null, startedAt: r.requestedAt }));
  }

  async _tell(userIds, payload) {
    const recipients = userIds.filter(Boolean).map((userId) => ({ userId }));
    if (!recipients.length) return;
    await require('./notificationOrchestrator').dispatch({
      eventKey: NOTIFICATION_EVENTS.ABSENCE_CREDITS_ACCESS, recipients,
      // No related id: a workspace has one request row, so every later step would look like a repeat and be dropped.
      payload,
    }).catch((error) => console.error('[absenceCredits] access notice failed:', error.message));
  }
}

module.exports = new AbsenceCreditAccessService();
