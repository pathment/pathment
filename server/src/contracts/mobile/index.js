/**
 * Request and response schemas for the routes the mobile app describes in
 * contracts/mobile-api-routes.json, keyed "METHOD /path" exactly as that file
 * keys them. One file per area; add a route's schemas to its area's file.
 *
 * Every route the app describes needs an entry here, and every entry here needs
 * a route the app describes: `npm run contract:mobile` fails on either gap.
 */
module.exports = {
  ...require('./dailyLog'),
};
