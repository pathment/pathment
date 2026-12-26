'use strict';

/**
 * When Edorax stops accepting a workspace's keys, its admins are told.
 *
 * The keys were rotated on Edorax and every course in the workspace stopped for
 * most of a day. The only sign was a label on Settings → Apps, which nobody had
 * a reason to open. Nothing here needs a database: the one connection row lives
 * in memory and Edorax is faked at the HTTP boundary.
 */

const { models } = require('../../src/db');
const { runWithRequestContext, getRequestContext } = require('../../src/utils/auditContext');
const { encrypt } = require('../../src/utils/secretCrypto');
const orchestrator = require('../../src/services/notificationOrchestrator');
const recipients = require('../../src/services/workspaceRecipients');
const buildmentClient = require('../../src/services/buildmentClient');
const courseService = require('../../src/services/courseService');
const externalAppService = require('../../src/services/externalAppService');
const { NOTIFICATION_EVENTS } = require('../../src/config/notificationMatrix');

const ORG = 'org-1';
const app = { id: 'app-1', name: 'EdoraX', integrationKey: 'buildment', backendUrl: 'http://edorax.test' };
const keys = (accessKey) => encrypt(JSON.stringify({ accessKey, secretKey: 's' }));
const realFetch = global.fetch;

let stored; // the organization_apps row
let answer; // Edorax's HTTP status

/** A loaded copy of the row, as each request gets its own. */
const load = () => ({
  ...stored, app,
  update: jest.fn(async function update(patch) { Object.assign(stored, patch); Object.assign(this, patch); return this; }),
});
const alerts = () => orchestrator.dispatch.mock.calls.map(([n]) => n).filter((n) => n.eventKey === NOTIFICATION_EVENTS.APP_KEYS_REJECTED);
const told = (alert) => alert.recipients.map((r) => r.userId);
const inWorkspace = (run) => runWithRequestContext({ organizationId: ORG }, run);
const callEdorax = () => inWorkspace(async () => {
  const connection = await externalAppService.getConnection(ORG, 'buildment');
  if (!connection) return null;
  return courseService._call(connection, (c) => buildmentClient.listCourses(c));
});

beforeEach(() => {
  answer = 401;
  stored = { id: 'row-1', organizationId: ORG, appId: app.id, status: 'connected', credentialsEncrypted: keys('old'), metadata: {} };
  global.fetch = jest.fn(async () => ({ ok: answer < 300, status: answer, json: async () => ({ error: 'no', connected: answer < 300, courses: [] }) }));
  jest.spyOn(models.OrganizationApp, 'findOne').mockImplementation(async ({ where }) => (
    !where.status || where.status === stored.status ? load() : null));
  jest.spyOn(models.OrganizationApp, 'update').mockImplementation(async (patch, { where }) => {
    if (!Object.entries(where).every(([k, v]) => stored[k] === v)) return [0];
    Object.assign(stored, patch);
    return [1];
  });
  jest.spyOn(recipients, 'admins').mockResolvedValue([{ id: 'owner' }, { id: 'admin' }]);
  orchestrator.dispatch.mockReset().mockResolvedValue({ delivered: 2, skipped: 0 });
});
afterEach(() => { jest.restoreAllMocks(); global.fetch = realFetch; });

it('tells the workspace admins, with a link to reconnect', async () => {
  await expect(callEdorax()).rejects.toMatchObject({ code: 'COURSES_NOT_CONNECTED' });
  expect(stored.status).toBe('error');
  expect(alerts()).toHaveLength(1);
  expect(told(alerts()[0])).toEqual(['owner', 'admin']);
  expect(alerts()[0].payload).toMatchObject({ title: expect.stringContaining('EdoraX'), actionUrl: '/admin/settings?tab=apps' });
});

it('looks for admins in the connection\'s own workspace, whatever the caller\'s context', async () => {
  let seen;
  recipients.admins.mockImplementation(async () => { seen = getRequestContext().organizationId; return [{ id: 'owner' }]; });
  await runWithRequestContext({ organizationId: 'another-org' }, () => externalAppService.markRejected(load()));
  expect(seen).toBe(ORG);
});

it('alerts once when many calls fail on the same keys together', async () => {
  const results = await Promise.allSettled([callEdorax(), callEdorax(), callEdorax()]);
  expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
  await callEdorax();
  expect(alerts()).toHaveLength(1);
});

it('alerts again for the next incident after a reconnect', async () => {
  await expect(callEdorax()).rejects.toBeTruthy();
  Object.assign(stored, { status: 'connected', credentialsEncrypted: keys('new') });
  await expect(callEdorax()).rejects.toBeTruthy();
  expect(alerts()).toHaveLength(2);
});

it('a late failure on the old keys leaves a renewed connection alone', async () => {
  const stale = load();
  stored.credentialsEncrypted = keys('new');
  await inWorkspace(() => externalAppService.markRejected(stale));
  expect(stored.status).toBe('connected');
  expect(alerts()).toHaveLength(0);
});

it('pressing Test tells the other admins, not the one looking at the answer', async () => {
  await expect(inWorkspace(() => externalAppService.test(ORG, app.id, { id: 'owner' }))).resolves.toMatchObject({ status: 'error', error: 'no' });
  expect(stored.status).toBe('error');
  expect(told(alerts()[0])).toEqual(['admin']);

  answer = 200;
  await expect(inWorkspace(() => externalAppService.test(ORG, app.id, { id: 'owner' }))).resolves.toMatchObject({ status: 'connected', error: null });
  expect(stored.status).toBe('connected');
});

it('Edorax being down is not a rejection: nothing is marked and nobody is told', async () => {
  answer = 503;
  await expect(callEdorax()).rejects.toMatchObject({ code: 'BUILDMENT_ERROR' });
  expect(stored.status).toBe('connected');
  expect(alerts()).toHaveLength(0);
});

it('failing to notify still reports the rejected keys', async () => {
  orchestrator.dispatch.mockRejectedValue(new Error('down'));
  await expect(callEdorax()).rejects.toMatchObject({ code: 'COURSES_NOT_CONNECTED' });
  expect(stored.status).toBe('error');
});
