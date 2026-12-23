'use strict';

/**
 * The rule the mobile contract check applies: does what one side gives fit
 * what the other takes? No database; pure schema comparison.
 */

const { fits } = require('../../src/contracts/fit');

const response = (server, app) => fits(server, app, { app: 'consumer' });
const request = (app, server) => fits(app, server, { app: 'producer' });

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const str = { type: 'string' };
const strs = { type: 'array', items: str };

describe('responses: what the server sends, read by the app', () => {
  it('fits when the server sends at least what the app reads', () => {
    expect(response(obj({ id: str, extra: str }, ['id', 'extra']), obj({ id: str }, ['id']))).toEqual([]);
  });

  // The daily log bug, in schema form.
  it('fails when the app reads a count and the server sends a list', () => {
    expect(response(obj({ tasksDone: strs }, ['tasksDone']), obj({ tasksDone: { type: 'number' } }, ['tasksDone'])))
      .toEqual(['tasksDone: array where number is expected']);
  });

  it('fails when the app reads a field the server never sends', () => {
    expect(response(obj({ id: str }, ['id']), obj({ id: str, streak: { type: 'number' } }, ['id'])))
      .toEqual(['streak: the app reads it, the server never sends it']);
  });

  it('fails when the app needs a field the server may leave out', () => {
    expect(response(obj({ id: str }), obj({ id: str }, ['id']))).toEqual(['id: required, but may be left out']);
  });

  it('fails when the server may send null and the app cannot take it', () => {
    const server = obj({ note: { type: ['string', 'null'] } }, ['note']);
    expect(response(server, obj({ note: str }, ['note']))).toEqual(['note: null where string is expected']);
    expect(response(server, obj({ note: { anyOf: [str, { type: 'null' }] } }))).toEqual([]);
  });

  it('reads an integer as a number, but not the other way round', () => {
    expect(response({ type: 'integer' }, { type: 'number' })).toEqual([]);
    expect(response({ type: 'number' }, { type: 'integer' })).toHaveLength(1);
  });

  it('fails when the server may send an enum value the app does not know', () => {
    const app = { type: 'string', enum: ['open', 'done'] };
    expect(response({ type: 'string', enum: ['open', 'done'] }, app)).toEqual([]);
    expect(response({ type: 'string', enum: ['open', 'done', 'archived'] }, app))
      .toEqual(['(the whole body): archived is not accepted (only open, done)']);
    expect(response(str, app)).toEqual(['(the whole body): any string where only open, done is accepted']);
  });

  it('names the field inside lists and objects', () => {
    const server = obj({ entries: { type: 'array', items: obj({ id: { type: 'number' } }, ['id']) } }, ['entries']);
    const app = obj({ entries: { type: 'array', items: obj({ id: str }, ['id']) } });
    expect(response(server, app)).toEqual(['entries[].id: number where string is expected']);
  });

  it('accepts anything where the app says anything', () => {
    expect(response(obj({ a: str }), {})).toEqual([]);
  });
});

describe('requests: what the app sends, accepted by the server', () => {
  it('fits when the server accepts what the app sends', () => {
    const app = obj({ tasksDone: strs, note: str }, ['tasksDone']);
    const server = obj({ tasksDone: strs, note: { type: ['string', 'null'] }, dateKey: str });
    expect(request(app, server)).toEqual([]);
  });

  it('fails when the app sends a field the server does not accept', () => {
    expect(request(obj({ taskIds: strs }, ['taskIds']), obj({ tasksDone: strs })))
      .toEqual(['taskIds: the app sends it, the server does not accept it']);
  });

  it('fails when the server requires a field the app may not send', () => {
    expect(request(obj({ note: str }), obj({ note: str }, ['note']))).toEqual(['note: required, but may be left out']);
    expect(request(obj({}), obj({ note: str }, ['note']))).toEqual(['note: the server requires it, the app never sends it']);
  });

  it('fails when the app sends a count where the server takes a list', () => {
    expect(request(obj({ tasksDone: { type: 'number' } }, ['tasksDone']), obj({ tasksDone: strs })))
      .toEqual(['tasksDone: number where array is expected']);
  });
});
