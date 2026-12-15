const { sequelize, models } = require('../db');
const { ForbiddenError } = require('../utils/errors/errorTypes');
const { requireWorkspaceId } = require('../utils/workspaceExecution');
const { runWithRequestContext, createAuditLog } = require('../utils/auditContext');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const { FEATURE } = require('../config/absenceCredits');
const { PERMISSIONS } = require('../config/permissions');
const ledger = require('./absenceCreditLedgerService');

const { fail, nameOf } = ledger.helpers;

/**
 * Who may use absence credits at all. It is a paid extra: a mentor asks, a
 * workspace admin confirms, and a Pathment operator turns it on with the same
 * feature override every other paid feature uses. The override is the only
 * thing that grants access; the request row only says how far the asking got.
 */
class AbsenceCreditAccessService {
  async entitled() {
    return require('./organizationService').entitlement(requireWorkspaceId(), FEATURE);
  }

  async assertEntitled() {
    if (!await this.entitled()) throw fail('ABSENCE_CREDITS_NOT_ENABLED', 'Absence credits are not turned on for this workspace', 403);
  }

  /** { status: 'active' | 'none' | 'requested' | 'confirmed', requestedBy, requestedAt } */
  async status() {
    if (await this.entitled()) return { status: 'active' };
    const row = await models.AbsenceCreditRequest.findOne({ include: [{ model: models.User, as: 'requester', attributes: ['id', 'firstName', 'lastName'] }] });
    if (!row || !['requested', 'confirmed'].includes(row.status)) return { status: 'none', declined: row?.status === 'declined' };
    return { status: row.status, requestedBy: row.requester ? nameOf(row.requester) : null, requestedAt: row.requestedAt, confirmedAt: row.confirmedAt };
  }

  /** Change the one request row under a lock. `work` returns the new values, or null to leave it. */
  async _change(work) {
    const organizationId = requireWorkspaceId();
    return sequelize.transaction(async (transaction) => {
      // The workspace row is the lock: the request row may not exist yet.
      await models.Organization.findByPk(organizationId, { attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
      const row = await models.AbsenceCreditRequest.findOne({ transaction });
      const values = await work(row);
      if (!values) return { row, changed: false };
      const saved = row ? await row.update(values, { transaction }) : await models.AbsenceCreditRequest.create(values, { transaction });
      return { row: saved, changed: true };
    });
  }

  async request(user) {
    if (!(await require('./authzService').clansWhereCan(user, PERMISSIONS.MENTEE_MANAGE)).length) throw new ForbiddenError('Only a mentor can ask for this');
    if (await this.entitled()) return this.status();
    const { changed } = await this._change((current) => (['requested', 'confirmed'].includes(current?.status) ? null : {
      status: 'requested', requestedBy: user.id, requestedAt: new Date(), confirmedBy: null, confirmedAt: null,
    }));
    if (changed) {
      const admins = await require('./workspaceRecipients').admins();
      await this._tell(admins.map((a) => a.id), {
        title: 'Absence credits requested',
        message: `${nameOf(user)} asked for absence credits. It is a paid extra: confirm the request and Pathment will contact you about the price before turning it on.`,
        actionUrl: '/admin/settings?tab=plan', actionLabel: 'See the request',
      });
    }
    return this.status();
  }

  /** An admin agrees to it (and may do so without a mentor asking first), or says no. */
  async decide(user, confirmed) {
    await require('./organizationService').assertCanManage(user, requireWorkspaceId());
    if (await this.entitled()) return this.status();
    const { row, changed } = await this._change((current) => {
      if (confirmed) {
        if (current?.status === 'confirmed') return null;
        const asked = current?.status === 'requested';
        return {
          status: 'confirmed', confirmedBy: user.id, confirmedAt: new Date(),
          requestedBy: asked ? current.requestedBy : user.id, requestedAt: asked ? current.requestedAt : new Date(),
        };
      }
      return ['requested', 'confirmed'].includes(current?.status) ? { status: 'declined' } : null;
    });
    if (changed) {
      createAuditLog({ userId: user.id, action: confirmed ? 'ABSENCE_CREDITS_CONFIRMED' : 'ABSENCE_CREDITS_DECLINED', entityType: 'AbsenceCreditRequest', entityId: row.id });
      if (row.requestedBy !== user.id) {
        await this._tell([row.requestedBy], {
          title: confirmed ? 'Absence credits: your admin said yes' : 'Absence credits: your admin said no',
          message: confirmed ? 'Pathment will now set it up. You will hear when you can turn it on for your clan.' : 'Your admin declined the request for absence credits.',
          actionUrl: '/mentor/review', actionLabel: 'Open Clan Review',
        });
      }
    }
    return this.status();
  }

  /** Called after an operator changes a workspace's overrides. Safe to call when nothing changed. */
  async entitlementChanged(organizationId) {
    // The slug too: links in the emails are built from it, and without one they
    // would open the default workspace instead of this one.
    const organization = await models.Organization.findByPk(organizationId, { attributes: ['id', 'slug'] });
    if (!organization) return undefined;
    return runWithRequestContext({ organizationId, organizationSlug: organization.slug }, async () => {
      const on = await this.entitled();
      if (!on) {
        await ledger.disableAll();
        await this._change((row) => (row?.status === 'active' ? { status: 'ended' } : null));
        return;
      }
      const { row, changed } = await this._change((current) => (current?.status === 'active' ? null : {
        status: 'active', requestedAt: current?.requestedAt || new Date(), requestedBy: current?.requestedBy || null,
      }));
      if (!changed) return;
      const admins = (await require('./workspaceRecipients').admins()).map((a) => a.id);
      const asker = row.requestedBy;
      if (asker && !admins.includes(asker)) {
        await this._tell([asker], {
          title: 'Absence credits are ready', message: 'You can now turn absence credits on for your clan. Nothing counts until you do.',
          actionUrl: '/mentor/review', actionLabel: 'Open Clan Review',
        });
      }
      await this._tell(admins, {
        title: 'Absence credits are ready', message: 'Mentors can now turn absence credits on for their clans. You can set the highest fine they may choose.',
        actionUrl: '/admin/absence-credits', actionLabel: 'Open absence credits',
      });
    });
  }

  /** Every workspace waiting for an operator. For the platform console only. */
  async waiting() {
    const rows = await models.AbsenceCreditRequest.findAll({
      where: { status: ['requested', 'confirmed'] }, skipOrganizationScope: true,
      include: [{ model: models.Organization, as: 'organization', attributes: ['id', 'name', 'slug', 'status'] }],
      order: [['requestedAt', 'ASC']],
    });
    return rows.map((r) => ({ organization: r.organization, status: r.status, requestedAt: r.requestedAt, confirmedAt: r.confirmedAt }));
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
