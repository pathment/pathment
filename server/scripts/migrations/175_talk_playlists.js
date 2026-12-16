/**
 * Migration: 175_talk_playlists
 *
 * Series of talks, and one talk with each meal (talkPlaylistsService,
 * mealTalksService).
 *
 *   talk_playlists                a named series, with a topic and an optional YouTube source
 *   talk_playlist_items           the talks in it, in order
 *   assigned_tasks.playlist_id    the series a meal talk came from
 *   assigned_tasks.meal_slot_id   the schedule block it was given for
 *   assigned_tasks.meal_date      the mentee's day it was given on
 *
 * A unique index holds the rule itself: one talk per meal per day.
 *
 * Additive: two new tables, three nullable columns, no row is changed. Safe to
 * run twice, and safe to run before the code that needs it.
 *
 * Rollback drops them, and refuses while any playlist exists. `--rollback
 * --force` drops them anyway; the talks themselves are never touched.
 *
 * Run:      node server/scripts/migrations/175_talk_playlists.js [--dry-run]
 * Rollback: node server/scripts/migrations/175_talk_playlists.js --rollback [--force]
 */
const sequelize = require('./_db');

const TABLES = [
  `CREATE TABLE IF NOT EXISTS talk_playlists (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      description TEXT,
      category_id UUID REFERENCES talk_categories(id) ON DELETE SET NULL,
      source_url TEXT,
      source_key VARCHAR(100),
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  `CREATE TABLE IF NOT EXISTS talk_playlist_items (
      playlist_id UUID NOT NULL REFERENCES talk_playlists(id) ON DELETE CASCADE,
      talk_id UUID NOT NULL REFERENCES talks(id) ON DELETE CASCADE,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (playlist_id, talk_id))`,
];

// Names and columns match the models.
const INDEXES = [
  'INDEX IF NOT EXISTS talk_playlists_org_created_idx ON talk_playlists (organization_id, created_at)',
  'UNIQUE INDEX IF NOT EXISTS talk_playlists_org_source_uniq ON talk_playlists (organization_id, source_key) WHERE source_key IS NOT NULL',
  'INDEX IF NOT EXISTS talk_playlist_items_talk_idx ON talk_playlist_items (talk_id)',
  'INDEX IF NOT EXISTS assigned_tasks_playlist_idx ON assigned_tasks (playlist_id)',
  `UNIQUE INDEX IF NOT EXISTS assigned_tasks_one_talk_per_meal
     ON assigned_tasks (mentee_id, clan_id, meal_slot_id, meal_date)
     WHERE meal_slot_id IS NOT NULL AND status <> 'cancelled'`,
];

async function up({ db = sequelize, dryRun = false } = {}) {
  console.log(`▶ Migration 175${dryRun ? ' (dry run)' : ''}`);
  console.log('  · creates talk_playlists and talk_playlist_items; adds playlist_id, meal_slot_id and meal_date to assigned_tasks');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }
  await db.transaction(async (transaction) => {
    for (const table of TABLES) await db.query(table, { transaction });
    await db.query(`ALTER TABLE assigned_tasks
      ADD COLUMN IF NOT EXISTS playlist_id UUID REFERENCES talk_playlists(id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS meal_slot_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS meal_date DATE`, { transaction });
    for (const index of INDEXES) await db.query(`CREATE ${index}`, { transaction });
  });
  console.log('✅ Migration 175 complete');
}

async function down({ db = sequelize, force = false } = {}) {
  console.log('▶ Rolling back migration 175');
  const [[{ present }]] = await db.query("SELECT to_regclass('talk_playlists') IS NOT NULL AS present");
  if (present && !force) {
    const [[{ count }]] = await db.query('SELECT COUNT(*)::int AS count FROM talk_playlists');
    if (count) throw new Error(`talk_playlists holds ${count} playlist(s). Pass --force to drop them.`);
  }
  await db.transaction(async (transaction) => {
    await db.query('ALTER TABLE assigned_tasks DROP COLUMN IF EXISTS meal_date, DROP COLUMN IF EXISTS meal_slot_id, DROP COLUMN IF EXISTS playlist_id', { transaction });
    await db.query('DROP TABLE IF EXISTS talk_playlist_items', { transaction });
    await db.query('DROP TABLE IF EXISTS talk_playlists', { transaction });
  });
  console.log('✅ Rollback 175 complete');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isRollback = args.some((a) => a === '--rollback' || a === '-r');
  (async () => {
    try {
      await (isRollback ? down({ force: args.includes('--force') }) : up({ dryRun: args.includes('--dry-run') }));
      process.exit(0);
    } catch (e) { console.error('❌ Migration failed:', e.message); process.exit(1); }
  })();
}

module.exports = { up, down };
