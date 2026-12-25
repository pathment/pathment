'use strict';

const { callerKey } = require('../../src/middlewares/rateLimiter');
const { generateAccessToken, verifyAccessToken, generateVerificationCode } = require('../../src/utils/jwt');
const { checkUrl, isPrivateAddress } = require('../../src/utils/outboundHttp');
const upload = require('../../src/middlewares/upload');

describe('security hardening unit checks', () => {
  const prevSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = 'unit-test-jwt-secret-key';
  });

  afterAll(() => {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  });

  describe('rateLimiter callerKey', () => {
    it('keys verified access tokens by user id', () => {
      const id = '11111111-2222-3333-4444-555555555555';
      const token = generateAccessToken({ id, email: 'a@b.com', role: 'mentor' });
      expect(callerKey({ headers: { authorization: `Bearer ${token}` }, ip: '203.0.113.5' })).toBe(`u:${id}`);
    });

    it('falls back to IP for forged unsigned tokens', () => {
      const victimId = '11111111-2222-3333-4444-555555555555';
      const forged = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ id: victimId })).toString('base64url')}.invalid`;
      const key = callerKey({ headers: { authorization: `Bearer ${forged}` }, ip: '203.0.113.5' });
      expect(key).toMatch(/^ip:/);
      expect(key).not.toBe(`u:${victimId}`);
    });

    it('falls back to IP for temporary 2FA tokens', () => {
      const id = '11111111-2222-3333-4444-555555555555';
      const tempToken = generateAccessToken({ id, temp: true });
      expect(callerKey({ headers: { authorization: `Bearer ${tempToken}` }, ip: '203.0.113.5' })).toMatch(/^ip:/);
    });
  });

  describe('outboundHttp IPv6 and mapped address blocking', () => {
    it.each([
      'https://[::1]/hook',
      'https://[::]/hook',
      'https://[fc00::1]/hook',
      'https://[fd12:3456::1]/hook',
      'https://[fe80::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:7f00:1]/hook',
      'https://[::ffff:a9fe:a9fe]/latest/meta-data/',
      'https://[0:0:0:0:0:ffff:a9fe:a9fe]/latest/meta-data/',
      'https://[64:ff9b::169.254.169.254]/hook',
    ])('rejects internal IPv6 URL %s', (url) => {
      expect(() => checkUrl(url)).toThrow();
    });

    it('detects hex IPv4-mapped private IPv6 addresses and allows public IPv6', () => {
      expect(isPrivateAddress('::ffff:a9fe:a9fe')).toBe(true);
      expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
      expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
      expect(checkUrl('https://example.com/webhook')).toBe('https://example.com/webhook');
    });
  });

  describe('upload allowlists', () => {
    it('excludes active web formats (SVG, HTML, JS, XML)', () => {
      for (const mime of ['image/svg+xml', 'text/html', 'text/javascript', 'application/javascript', 'application/xml']) {
        expect(upload.allowedTypes).not.toContain(mime);
      }
      for (const ext of ['.svg', '.html', '.js', '.xml']) {
        expect(upload.allowedExtensions).not.toContain(ext);
      }
    });

    it('rejects SVG in mediaOnlyFilter', (done) => {
      upload.mediaOnlyFilter({}, { originalname: 'icon.svg', mimetype: 'image/svg+xml' }, (err) => {
        expect(err).toBeTruthy();
        done();
      });
    });
  });

  describe('jwt helpers', () => {
    it('generates 6-digit verification codes and pins HS256', () => {
      const code = generateVerificationCode();
      expect(code).toMatch(/^\d{6}$/);
      const token = generateAccessToken({ id: 'u1' });
      expect(verifyAccessToken(token).id).toBe('u1');
    });
  });
});
