/**
 * The API mounts every route file at start-up, so a route naming a handler that
 * does not exist stops the whole server, not one endpoint. `npm run lint` only
 * parses the files and cannot see that; this loads them.
 */
test('every route file loads, so the server can start', () => {
  expect(() => require('../../src/routes')).not.toThrow();
});
