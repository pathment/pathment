/**
 * Calling other people's servers safely (webhooks out, pull connectors in).
 *
 *  - https only (plain http only in local development, with
 *    WEBHOOKS_ALLOW_PRIVATE=true or OUTBOUND_ALLOW_PRIVATE=true)
 *  - never a private, loopback or link-local address — checked when the
 *    connection is made, so a DNS answer can't be switched to an internal
 *    address after the URL was checked
 *  - redirects are followed only on request, each hop checked again, and the
 *    credentials are dropped if a redirect leaves the original host
 *  - a time limit and a size limit on every response
 */
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const { ValidationError } = require('./errors/errorTypes');

const allowInsecure = () => process.env.NODE_ENV !== 'production'
  && (process.env.WEBHOOKS_ALLOW_PRIVATE === 'true' || process.env.OUTBOUND_ALLOW_PRIVATE === 'true');

function stripBrackets(host) {
  const s = String(host || '').trim();
  return s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
}

function expandIpv6(raw) {
  const ip = stripBrackets(raw).toLowerCase().split('%')[0];
  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  let work = ip;
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.slice(lastColon + 1).includes('.')) {
    const v4 = work.slice(lastColon + 1);
    if (!net.isIPv4(v4)) return null;
    const parts = v4.split('.').map(Number);
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

function isPrivateAddress(address) {
  const ip = stripBrackets(address);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || a >= 224;
  }
  const g = expandIpv6(ip);
  if (!g) return true; // fail closed on unparseable IP
  // :: (unspecified) and ::1 (loopback)
  const firstSixZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (firstSixZero && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-mapped (::ffff:0:0/96) and IPv4-translated / NAT64 (64:ff9b::/96)
  const isMapped = (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff)
    || (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0);
  if (isMapped) {
    const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
    return isPrivateAddress(v4);
  }
  // Unique-local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

/** dns.lookup that refuses internal addresses — used for every connection. */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad && !allowInsecure()) return callback(new Error(`Refusing to call an internal address (${bad.address})`));
    const first = list[0];
    if (options.all) return callback(null, list);
    return callback(null, first.address, first.family);
  });
}

/**
 * A URL we may call, normalised — or a ValidationError saying why not.
 * `credentialsMessage` is what to say when someone puts user:pass in the URL.
 */
function checkUrl(raw, { credentialsMessage = 'Leave credentials out of the URL' } = {}) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw new ValidationError('That is not a valid URL'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowInsecure())) throw new ValidationError('The URL must start with https://');
  if (url.username || url.password) throw new ValidationError(credentialsMessage);
  const host = stripBrackets(url.hostname);
  if (!allowInsecure() && (net.isIP(host) ? isPrivateAddress(host) : /^(localhost|.*\.local|.*\.internal)$/i.test(host))) {
    throw new ValidationError('The URL must be reachable on the public internet');
  }
  if (url.href.length > 2000) throw new ValidationError('The URL is too long');
  return url.href;
}

/** A failure talking to the other server, with a message fit to show an admin. */
class OutboundError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

/**
 * One request. Resolves { status, headers, body (text), ms, url (after redirects) }.
 * Rejects with an OutboundError on a network failure, a timeout or a response
 * over `maxBytes`. Non-2xx statuses resolve; the caller decides.
 */
function request(urlString, {
  method = 'GET', headers = {}, body = null, timeoutMs = 10_000, maxBytes = 1_000_000, maxRedirects = 0, truncate = false, secretHeaders = [],
} = {}) {
  const secret = new Set(['authorization', 'cookie', ...secretHeaders.map((h) => String(h).toLowerCase())]);
  const started = Date.now();
  const once = (target, hopHeaders, redirectsLeft) => new Promise((resolve, reject) => {
    let url;
    try { url = new URL(checkUrl(target)); } catch (e) { reject(new OutboundError(e.message)); return; }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method,
      headers: { 'Accept-Encoding': 'identity', ...hopHeaders, ...(body != null ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      timeout: timeoutMs,
      lookup: safeLookup,
    }, (res) => {
      const status = res.statusCode;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const next = new URL(res.headers.location, url);
        // Credentials only go to the host they were given for.
        const nextHeaders = next.host === url.host ? hopHeaders
          : Object.fromEntries(Object.entries(hopHeaders).filter(([k]) => !secret.has(k.toLowerCase())));
        once(next.href, nextHeaders, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      let size = 0;
      let done = false;
      res.on('data', (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > maxBytes) {
          done = true;
          if (truncate) {
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            res.destroy();
            resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - started, url: url.href });
          } else {
            res.destroy();
            reject(new OutboundError(`The response is larger than ${Math.round(maxBytes / 1_000_000)} MB`, status));
          }
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (done) return;
        done = true;
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - started, url: url.href });
      });
      res.on('error', (e) => { if (!done) { done = true; reject(new OutboundError(e.message, status)); } });
    });
    req.on('timeout', () => { req.destroy(new OutboundError(`No response within ${Math.round(timeoutMs / 1000)} seconds`)); });
    req.on('error', (e) => reject(e instanceof OutboundError ? e : new OutboundError(e.message)));
    req.end(body == null ? undefined : body);
  });
  return once(urlString, headers, maxRedirects);
}

module.exports = { allowInsecure, isPrivateAddress, safeLookup, checkUrl, request, OutboundError };
