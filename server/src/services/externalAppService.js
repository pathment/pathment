const { Op } = require('sequelize');
const { models } = require('../db');
const { NotFoundError, ConflictError, ValidationError } = require('../utils/errors/errorTypes');
const { INTEGRATIONS } = require('../config/externalApps');
const { encrypt, decrypt, mask } = require('../utils/secretCrypto');
const organizationService = require('./organizationService');
const buildmentClient = require('./buildmentClient');
const { NOTIFICATION_EVENTS } = require('../config/notificationMatrix');
const logger = require('../utils/logger');

/**
 * externalAppService - the external app catalog + per-workspace connections.
 *
 * Two audiences:
 *  - Workspace admins see the ACTIVE catalog annotated with whether their own
 *    workspace has connected each app, and connect/disconnect apps.
 *  - Platform admins author the catalog itself (create/update/delete). The
 *    catalog is global, so those writes affect every workspace.
 *
 * Connecting an integration-backed app means: the admin enters the provider's
 * keys, the provider verifies them, and only then are they stored (encrypted).
 * A connection is therefore always one the provider has confirmed at least once.
 */

// integrationKey → verify(credentials) → { connected, error, metadata }.
// `credentials` here already carries the app's backend URL (see withEndpoint).
const VERIFIERS = {
  buildment: async (credentials) => {
    const result = await buildmentClient.verifyConnection(credentials);
    return {
      connected: result.connected,
      error: result.error,
      metadata: { organizationSlug: result.organizationSlug, organizationName: result.organizationName },
    };
  },
};

const catalogShape = (app) => ({
  id: app.id,
  name: app.name,
  type: app.type,
  description: app.description || null,
  iconUrl: app.iconUrl || null,
  integrationKey: app.integrationKey || null,
  backendUrl: app.backendUrl || null,
  frontendUrl: app.frontendUrl || null,
  isActive: app.isActive,
  createdAt: app.createdAt,
  updatedAt: app.updatedAt
});

const filterWhere = ({ search, type } = {}) => {
  const where = {};
  if (type) where.type = type;
  const term = (search || '').trim();
  if (term) where.name = { [Op.iLike]: `%${term}%` };
  return where;
};

/** Stored without a trailing slash; '' / null clear it. */
const cleanUrl = (value) => String(value || '').trim().replace(/\/+$/, '') || null;

/**
 * The stored keys plus where to send them. The URL lives on the catalog app,
 * not in the encrypted blob, so a platform owner changing it applies to every
 * workspace at once without anyone reconnecting.
 */
const withEndpoint = (app, credentials) => ({ ...credentials, backendUrl: app?.backendUrl || undefined });

const isDuplicateName = (error) => error?.name === 'SequelizeUniqueConstraintError';

const workspaceShape = (app, row) => ({
  id: app.id,
  name: app.name,
  type: app.type,
  description: app.description || null,
  iconUrl: app.iconUrl || null,
  // Only apps with a server-side integration can be connected; the fields are
  // what the connect dialog asks for.
  connectable: Boolean(INTEGRATIONS[app.integrationKey]),
  credentialFields: INTEGRATIONS[app.integrationKey]?.credentialFields || [],
  connected: Boolean(row),
  status: row ? row.status : null,
  credentialsMasked: row?.credentialsMasked || null,
  accountName: row?.metadata?.organizationName || null,
  connectedAt: row ? row.createdAt : null,
  lastVerifiedAt: row?.lastVerifiedAt || null
});

/** Trim and require every field the integration declares; drop anything else. */
function cleanCredentials(integrationKey, input = {}) {
  const clean = {};
  for (const field of INTEGRATIONS[integrationKey].credentialFields) {
    const value = typeof input?.[field.key] === 'string' ? input[field.key].trim() : '';
    if (!value) throw new ValidationError(`${field.label} is required`);
    clean[field.key] = value;
  }
  return clean;
}

class ExternalAppService {
  // ── workspace view ──────────────────────────────────────────────────────
  async listForOrganization(organizationId, filters = {}) {
    const orgId = organizationId || await organizationService.currentId();
    const [apps, connections] = await Promise.all([
      models.ExternalApp.findAll({ where: { ...filterWhere(filters), isActive: true }, order: [['name', 'ASC']] }),
      models.OrganizationApp.findAll({ where: { organizationId: orgId } })
    ]);
    const rowByApp = new Map(connections.map((row) => [row.appId, row]));
    return apps.map((app) => workspaceShape(app, rowByApp.get(app.id)));
  }

  /**
   * Verify the keys with the provider, then store them. Nothing is saved when
   * the provider says no, so a failed attempt never replaces working keys.
   * Connecting an already-connected app replaces its keys (rotation).
   */
  async connect(user, organizationId, appId, credentialsInput) {
    const orgId = organizationId || await organizationService.currentId();
    const app = await models.ExternalApp.findOne({ where: { id: appId, isActive: true } });
    if (!app) throw new NotFoundError('App not found');
    if (!INTEGRATIONS[app.integrationKey]) throw new ValidationError(`${app.name} cannot be connected yet`);

    const credentials = cleanCredentials(app.integrationKey, credentialsInput);
    const result = await VERIFIERS[app.integrationKey](withEndpoint(app, credentials));
    if (!result.connected) {
      throw new ValidationError(`${app.name} did not accept these keys${result.error ? `: ${result.error}` : ''}`);
    }

    const values = {
      status: 'connected',
      credentialsEncrypted: encrypt(JSON.stringify(credentials)),
      credentialsMasked: mask(credentials[INTEGRATIONS[app.integrationKey].credentialFields[0].key]),
      metadata: result.metadata || {},
      lastVerifiedAt: new Date()
    };
    const [row, created] = await models.OrganizationApp.findOrCreate({
      where: { organizationId: orgId, appId },
      defaults: { organizationId: orgId, appId, connectedBy: user.id, ...values }
    });
    if (!created) await row.update({ ...values, connectedBy: user.id });
    return workspaceShape(app, row);
  }

  /** Re-verify the stored keys and record the outcome. */
  async test(organizationId, appId, user = null) {
    const orgId = organizationId || await organizationService.currentId();
    const row = await models.OrganizationApp.findOne({
      where: { organizationId: orgId, appId },
      include: [{ model: models.ExternalApp, as: 'app' }]
    });
    if (!row) throw new NotFoundError('App is not connected');
    const integrationKey = row.app?.integrationKey;
    if (!INTEGRATIONS[integrationKey] || !row.credentialsEncrypted) {
      throw new ValidationError('This connection has no keys to test. Connect it again');
    }
    const result = await VERIFIERS[integrationKey](withEndpoint(row.app, JSON.parse(decrypt(row.credentialsEncrypted))));
    if (!result.connected) {
      // Whoever pressed Test is looking at the answer; the other admins are not.
      await this.markRejected(row, { exceptUserId: user?.id });
      return { appId, status: 'error', error: result.error };
    }
    await row.update({ status: 'connected', metadata: result.metadata || {}, lastVerifiedAt: new Date() });
    return { appId, status: row.status, error: null };
  }

  async disconnect(organizationId, appId) {
    const orgId = organizationId || await organizationService.currentId();
    const row = await models.OrganizationApp.findOne({ where: { organizationId: orgId, appId } });
    if (!row) throw new NotFoundError('App is not connected');
    await row.destroy();
    return { appId, connected: false };
  }

  // ── for integration services (never exposed over HTTP) ──────────────────
  /**
   * The workspace's live connection to an integration, with decrypted
   * credentials — or null when it is not connected / the keys were rejected.
   */
  async getConnection(organizationId, integrationKey) {
    const orgId = organizationId || await organizationService.currentId();
    const row = await models.OrganizationApp.findOne({
      where: { organizationId: orgId, status: 'connected' },
      include: [{ model: models.ExternalApp, as: 'app', where: { integrationKey, isActive: true }, required: true }]
    });
    if (!row || !row.credentialsEncrypted) return null;
    return {
      row,
      credentials: withEndpoint(row.app, JSON.parse(decrypt(row.credentialsEncrypted))),
      metadata: row.metadata || {},
      endpoint: { backendUrl: row.app.backendUrl || null, frontendUrl: row.app.frontendUrl || null },
    };
  }

  /**
   * The provider rejected the stored keys: stop offering the integration and
   * tell the workspace's admins. `row` needs its `app` loaded.
   *
   * One conditional UPDATE decides both. Many calls can fail on the same keys
   * at once, and only the one that moves connected → error alerts. Matching the
   * keys that were refused means a late failure on old keys cannot switch off a
   * connection an admin has just renewed.
   */
  async markRejected(row, { exceptUserId = null } = {}) {
    const [changed] = await models.OrganizationApp.update({ status: 'error' }, {
      where: {
        id: row.id, organizationId: row.organizationId, status: 'connected', credentialsEncrypted: row.credentialsEncrypted
      }
    });
    if (changed) await this._alertRejected(row, exceptUserId);
  }

  /** Never fatal: the connection is already marked, and the caller has its own error to raise. */
  async _alertRejected(row, exceptUserId) {
    try {
      const { runWithRequestContext, getRequestContext } = require('../utils/auditContext');
      // Always the connection's own workspace, whatever context the call ran in.
      await runWithRequestContext({ ...getRequestContext(), organizationId: row.organizationId }, async () => {
        const admins = await require('./workspaceRecipients').admins();
        const recipients = admins.filter((a) => a.id !== exceptUserId).map((a) => ({ userId: a.id }));
        const name = row.app?.name || 'A connected app';
        await require('./notificationOrchestrator').dispatch({
          eventKey: NOTIFICATION_EVENTS.APP_KEYS_REJECTED,
          recipients,
          // No related entity: it would dedupe the next incident against this one.
          payload: {
            title: `${name} rejected this workspace's keys`,
            message: `${name} no longer accepts the keys saved in Pathment, so anything that uses it has stopped. The keys may have been changed in ${name}. Reconnect it with the current keys in Settings → Apps.`,
            actionUrl: '/admin/settings?tab=apps',
            actionLabel: 'Open Apps',
            emailActionLabel: `Reconnect ${name}`
          }
        });
      });
    } catch (error) {
      logger.error('Admins not told about rejected app keys', { organizationId: row.organizationId, appId: row.appId, message: error.message });
    }
  }

  // ── catalog authoring (platform admin) ──────────────────────────────────
  async listCatalog(filters = {}) {
    const apps = await models.ExternalApp.findAll({ where: filterWhere(filters), order: [['name', 'ASC']] });
    return apps.map(catalogShape);
  }

  async create(data, user) {
    try {
      const app = await models.ExternalApp.create({
        name: data.name,
        type: data.type,
        description: data.description || null,
        iconUrl: data.iconUrl || null,
        integrationKey: data.integrationKey || null,
        backendUrl: cleanUrl(data.backendUrl),
        frontendUrl: cleanUrl(data.frontendUrl),
        isActive: data.isActive !== false,
        createdBy: user?.id || null
      });
      return catalogShape(app);
    } catch (error) {
      if (isDuplicateName(error)) throw new ConflictError('An app with that name or integration already exists');
      throw error;
    }
  }

  async update(id, data) {
    const app = await models.ExternalApp.findByPk(id);
    if (!app) throw new NotFoundError('App not found');
    const patch = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.type !== undefined) patch.type = data.type;
    if (data.description !== undefined) patch.description = data.description || null;
    if (data.iconUrl !== undefined) patch.iconUrl = data.iconUrl || null;
    if (data.integrationKey !== undefined) patch.integrationKey = data.integrationKey || null;
    if (data.backendUrl !== undefined) patch.backendUrl = cleanUrl(data.backendUrl);
    if (data.frontendUrl !== undefined) patch.frontendUrl = cleanUrl(data.frontendUrl);
    if (data.isActive !== undefined) patch.isActive = data.isActive;
    try {
      await app.update(patch);
    } catch (error) {
      if (isDuplicateName(error)) throw new ConflictError('An app with that name or integration already exists');
      throw error;
    }
    return catalogShape(app);
  }

  /** Deleting a catalog app also removes every workspace's connection to it (FK cascade). */
  async remove(id) {
    const app = await models.ExternalApp.findByPk(id);
    if (!app) throw new NotFoundError('App not found');
    await app.destroy();
    return { removed: true };
  }
}

module.exports = new ExternalAppService();
