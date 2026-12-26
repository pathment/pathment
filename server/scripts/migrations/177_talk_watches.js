/**
 * Migration: 177_talk_watches
 *
 * How much of each SafeStream talk a mentee has played, per task
 * (talkWatchService). It fills the task's daily log and sends the task to the
 * mentor when its talks are finished.
 *
 * Additive: one new table, no row is changed. Safe to run twice, and safe to
 * run before the code that needs it. Run it before deploying that code.
 *
 * Rollback drops it, and refuses while it holds anything. `--rollback --force`
 * drops it anyway; tasks, submissions and daily logs are never touched.
 *
 * Run:      node server/scripts/migrations/177_talk_watches.js [--dry-run]
 * Rollback: node server/scripts/migrations/177_talk_watches.js --rollback [--force]
 */
const sequelize = require('./_db');

async function up({ db = sequelize, dryRun = false } = {}) {
  console.log(`▶ Migration 177${dryRun ? ' (dry run)' : ''}`);
  console.log('  · creates talk_watches');
  if (dryRun) { console.log('  (dry run: nothing written)'); return; }
  await db.transaction(async (transaction) => {
    await db.query(`CREATE TABLE IF NOT EXISTS talk_watches (
      assigned_task_id UUID NOT NULL REFERENCES assigned_tasks(id) ON DELETE CASCADE,
      talk_id UUID NOT NULL REFERENCES talks(id) ON DELETE CASCADE,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      duration_sec INTEGER NOT NULL,
      watched_sec INTEGER NOT NULL DEFAULT 0,
      spans JSONB NOT NULL DEFAULT '[]',
      days JSONB NOT NULL DEFAULT '{}',
      completed_at TIMESTAMPTZ,
      handed_in_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (assigned_task_id, talk_id))`, { transaction });
    await db.query('CREATE INDEX IF NOT EXISTS talk_watches_talk_idx ON talk_watches (talk_id)', { transaction });
  });
  console.log('✅ Migration 177 complete');
}

async function down({ db = sequelize, force = false } = {}) {
  console.log('▶ Rolling back migration 177');
  const [[{ present }]] = await db.query("SELECT to_regclass('talk_watches') IS NOT NULL AS present");
  if (present && !force) {
    const [[{ count }]] = await db.query('SELECT COUNT(*)::int AS count FROM talk_watches');
    if (count) throw new Error(`talk_watches holds ${count} row(s). Pass --force to drop them.`);
  }
  await db.query('DROP TABLE IF EXISTS talk_watches');
  console.log('✅ Rollback 177 complete');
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
