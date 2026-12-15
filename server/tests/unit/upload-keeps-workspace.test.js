'use strict';

/**
 * A multipart request must still know its workspace once the file is read.
 *
 * Multer calls next() from the request's stream events, which belong to the
 * connection, not to the request's AsyncLocalStorage context. Everything after
 * an upload then ran with no workspace: the ORM had no tenant to scope to.
 */

jest.mock('../../src/db', () => ({ models: {} }));

const express = require('express');
const request = require('supertest');
const upload = require('../../src/middlewares/upload');
const { runWithRequestContext, getRequestContext } = require('../../src/utils/auditContext');

const image = { maxBytes: 1024, typeMessage: 'type', sizeMessage: 'size' };
const app = express();
app.use((req, _res, next) => runWithRequestContext({ organizationId: 'org-a' }, next));
const answer = (_req, res) => res.json(getRequestContext());
app.post('/single', upload.singleSafe('file'), answer);
app.post('/large', upload.singleSafeLarge('file'), answer);
app.post('/media', upload.singleSafeMedia('file'), answer);
app.post('/array', upload.arraySafe('file', 2), answer);
app.post('/image', upload.singleSafeImage('file', image), answer);
app.use((_err, _req, res, _next) => res.status(400).json(getRequestContext()));

test.each(['/single', '/large', '/media', '/array', '/image'])('%s', async (path) => {
  const res = await request(app).post(path).attach('file', Buffer.from('x'), { filename: 'a.png', contentType: 'image/png' });
  expect(res.status).toBe(200);
  expect(res.body.organizationId).toBe('org-a');
});

test('also when the file is refused', async () => {
  const res = await request(app).post('/image').attach('file', Buffer.alloc(5000), { filename: 'a.png', contentType: 'image/png' });
  expect(res.status).toBe(400);
  expect(res.body.organizationId).toBe('org-a');
});
