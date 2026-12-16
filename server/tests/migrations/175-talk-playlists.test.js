'use strict';

/** Migration 175: apply, re-run and rollback, and its tables match the models. */

const { sequelize: db, models } = require('../../src/db');
const { cleanDb } = require('../helpers/seed');
const migration = require('../../scripts/migrations/175_talk_playlists');

const columns = async (table) => Object.keys(await db.getQueryInterface().describeTable(table)).sort();
const fields = (model) => Object.values(model.rawAttributes).map((a) => a.field).sort();

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await migration.up({ db });
  await cleanDb();
});
// Later suites use the same database: leave it migrated.
afterAll(() => migration.up({ db }));

it('matches the models, and is a no-op the second time', async () => {
  await migration.down({ db });
  expect(await columns('assigned_tasks')).not.toContain('playlist_id');
  await migration.up({ db });
  await migration.up({ db });
  expect(await columns('talk_playlists')).toEqual(fields(models.TalkPlaylist));
  expect(await columns('talk_playlist_items')).toEqual(fields(models.TalkPlaylistItem));
  expect(await columns('assigned_tasks')).toEqual(expect.arrayContaining(['playlist_id', 'meal_slot_id', 'meal_date']));
});

it('refuses to roll back over playlists unless forced, and never touches the talks', async () => {
  await models.Talk.create({ title: 'T', url: 'https://vimeo.com/1', urlKey: 'https://vimeo.com/1' });
  await models.TalkPlaylist.create({ title: 'Seerah Series' });
  await expect(migration.down({ db })).rejects.toThrow(/holds 1 playlist/);
  await migration.down({ db, force: true });
  expect(await columns('assigned_tasks')).not.toContain('meal_slot_id');
  expect(await models.Talk.count()).toBe(1);
});
