#!/usr/bin/env node
/**
 * Does every route the mobile app calls still exist on this server?
 *
 * The mobile app (a separate, private repository) shares this API with the web
 * app. Removing or renaming a route here breaks every installed copy of it, and
 * nothing in this repo used to notice: in December 2026 mobile was still calling
 * six routes that had been removed weeks earlier.
 *
 * contracts/mobile-api-routes.json is the list of routes mobile calls, generated
 * in the mobile repo (`npm run contract`) and copied here. This script loads the
 * real Express router, with no database, and asks it whether each one would be
 * handled. Matching goes through Express's own layers, so mount prefixes, `:id`
 * parameters and nested routers behave exactly as they do for a real request.
 *
 * contracts/mobile-known-gaps.json lists routes mobile calls that are already
 * gone, each with a reason. They are reported, not failed, so the check can
 * guard against new breakage while those are fixed in the app. The list must
 * stay true: a gap that mobile no longer calls, or that the server serves
 * again, fails the check until it is removed.
 *
 * Where the mobile list also carries a route's `request` (what the app sends)
 * and `response` (the fields it reads), the server's own Joi schemas for that
 * route, in src/contracts/mobile, must fit them: the server must accept what
 * the app sends and send what the app reads. The rule is src/contracts/fit.js.
 * Each side's schemas must cover the same routes, so neither can go stale.
 *
 *   npm run contract:mobile
 */
const fs = require('fs');
const path = require('path');
const joiToJson = require('joi-to-json');
const { fits } = require('../src/contracts/fit');
const serverSchemas = require('../src/contracts/mobile');

const ROOT = path.resolve(__dirname, '..');
const CONTRACT = path.join(ROOT, 'contracts', 'mobile-api-routes.json');
const GAPS = path.join(ROOT, 'contracts', 'mobile-known-gaps.json');
/** What a :param in the mobile list stands for when matching a real route. */
const SAMPLE_PARAM = 'contract-param';

/**
 * Would this router handle `method path`? Walks the stack the way Express does
 * for a request: a sub-router consumes the prefix it matched, a route must
 * match the rest exactly and accept the method.
 */
function handles(stack, method, requestPath) {
  for (const layer of stack) {
    if (layer.route) {
      if (layer.match(requestPath) && layer.route._handles_method(method)) return true;
    } else if (layer.handle && Array.isArray(layer.handle.stack)) {
      if (!layer.match(requestPath)) continue;
      const rest = requestPath.slice(layer.path.length) || '/';
      if (handles(layer.handle.stack, method, rest.startsWith('/') ? rest : `/${rest}`)) return true;
    }
  }
  return false;
}

/**
 * Compare the app's request and response schemas with the server's.
 * @returns {string[]} problems, each prefixed with its route
 */
function schemaProblems(routes) {
  const problems = [];
  const described = new Set();
  for (const route of routes) {
    if (!route.request && !route.response) continue;
    const key = `${route.method} ${route.path}`;
    described.add(key);
    const server = serverSchemas[key];
    if (!server) {
      problems.push(`${key}: the app describes it; add its schemas to src/contracts/mobile`);
      continue;
    }
    for (const part of ['request', 'response']) {
      if (!route[part]) continue;
      if (!server[part]) {
        problems.push(`${key}: the app describes its ${part}; the server has no ${part} schema`);
        continue;
      }
      const serverJson = joiToJson(server[part]);
      const found =
        part === 'request'
          ? fits(route.request, serverJson, { app: 'producer' })
          : fits(serverJson, route.response, { app: 'consumer' });
      for (const problem of found) problems.push(`${key} ${part}: ${problem}`);
    }
  }
  for (const key of Object.keys(serverSchemas)) {
    if (!described.has(key)) problems.push(`${key}: has server schemas, but the app no longer describes it; remove them`);
  }
  return { problems, described: described.size };
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main() {
  // Routes are loaded for their shape only. Nothing here may reach a database.
  process.env.NODE_ENV = process.env.NODE_ENV || 'test';
  const router = require('../src/routes');

  const contract = readJson(CONTRACT, null);
  if (!contract || !Array.isArray(contract.routes)) {
    console.error(`No route list at ${path.relative(ROOT, CONTRACT)}.`);
    return 1;
  }
  const gaps = readJson(GAPS, { gaps: [] }).gaps || [];
  const gapKey = (r) => `${r.method} ${r.path}`;
  const known = new Map(gaps.map((g) => [gapKey(g), g]));
  const called = new Set(contract.routes.map(gapKey));

  const broken = [];
  const knownStillBroken = [];
  const fixedGaps = [];
  for (const route of contract.routes) {
    const concrete = route.path.replace(/:param/g, SAMPLE_PARAM);
    const ok = handles(router.stack, route.method.toLowerCase(), concrete);
    const gap = known.get(gapKey(route));
    if (ok && gap) fixedGaps.push(route);
    else if (!ok && gap) knownStillBroken.push({ ...route, reason: gap.reason });
    else if (!ok) broken.push(route);
  }
  const staleGaps = gaps.filter((g) => !called.has(gapKey(g)));

  console.log(`Mobile calls ${contract.routes.length} routes. ${contract.routes.length - broken.length - knownStillBroken.length} exist here.`);
  if (knownStillBroken.length) {
    console.log(`\n${knownStillBroken.length} known gaps, already gone and waiting on a mobile fix:`);
    for (const r of knownStillBroken) console.log(`  ${r.method} ${r.path}  (${r.reason})`);
  }

  let failed = false;
  if (broken.length) {
    failed = true;
    console.error(`\n${broken.length} routes the mobile app calls do not exist on this server:`);
    for (const r of broken) console.error(`  ${r.method} ${r.path}  <- ${r.calledFrom.join(', ')}`);
    console.error(
      '\nKeep the route, or change the mobile app first and refresh contracts/mobile-api-routes.json. ' +
        'Installed copies of the app keep calling it either way, so a removal needs a release of the app first.',
    );
  }
  if (fixedGaps.length) {
    failed = true;
    console.error('\nThese known gaps are served again. Take them out of contracts/mobile-known-gaps.json:');
    for (const r of fixedGaps) console.error(`  ${r.method} ${r.path}`);
  }
  if (staleGaps.length) {
    failed = true;
    console.error('\nMobile no longer calls these. Take them out of contracts/mobile-known-gaps.json:');
    for (const g of staleGaps) console.error(`  ${g.method} ${g.path}`);
  }
  if (!failed) console.log('\nNo route mobile depends on is missing.');

  const shapes = schemaProblems(contract.routes);
  if (shapes.problems.length) {
    failed = true;
    console.error(`\nWhat the app sends or reads no longer fits this server (${shapes.problems.length}):`);
    for (const problem of shapes.problems) console.error(`  ${problem}`);
    console.error(
      '\nAdd rather than change: keep the old field alongside a new one until a released app stops ' +
        'using it. If the app changed, refresh contracts/mobile-api-routes.json from the mobile repo.',
    );
  } else if (shapes.described) {
    console.log(`Requests and responses fit for the ${shapes.described} routes the app describes.`);
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  let code = 1;
  try {
    code = main();
  } catch (error) {
    console.error(error);
  }
  // Loading the routes opens handles (timers, pools) that would keep node alive.
  process.exit(code);
}

module.exports = { handles, schemaProblems };
