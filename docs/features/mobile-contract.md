# Mobile contract

The mobile app (a separate, private repository) shares this API. Phones update
slowly, so a change here can break installed copies of the app for weeks. Two
checks in `npm run contract:mobile` stop that, both against
`server/contracts/mobile-api-routes.json`, which the mobile repo generates
(`npm run contract` there) and which is copied here.

## Routes

Every route the app calls must still exist. The script loads the real Express
router, with no database, and matches each route through Express's own layers.
`contracts/mobile-known-gaps.json` can list a route already gone, with a reason,
while the app is fixed; it fails once the gap is fixed or no longer called.

## Requests and responses

Some routes in the list also carry `request` (what the app sends) and
`response` (the fields it reads), as JSON Schema converted from the app's zod
schemas. For each one, the server's Joi schemas in `src/contracts/mobile/` must
fit them, by the rule in `src/contracts/fit.js`:

- the server accepts every field the app sends, with the type it sends;
- the server sends every field the app reads, with a type the app takes, and
  always sends the ones the app requires;
- null and enum values the server may send are ones the app handles.

The server may send more than the app reads and accept more than it sends.
Formats, patterns and lengths are not compared: they describe a good value, not
the shape that breaks a client.

Both sides must cover the same routes: a route the app describes needs server
schemas, and server schemas for a route the app no longer describes fail too.

`tests/contracts/mobile-schemas.test.js` calls each of those routes for real
and validates the answer against the server's schemas, so the schemas cannot
claim something the server stopped doing. It needs the test database and is not
in CI, like the rest of the server suite; run it when you touch one of these
routes or their schemas.

## When the check fails

- **A route or field you removed or renamed:** add rather than change. Keep the
  old one alongside the new until a released app stops using it.
- **The app changed:** refresh `contracts/mobile-api-routes.json` from the
  mobile repo, in a PR of its own or with the server change it needs.
- **A new route described by the app:** write its Joi schemas in the area's file
  under `src/contracts/mobile/`, and add a case to the schema test.

Covered so far: `GET` and `POST /mentee/daily-log`. Other routes have route
coverage only.
