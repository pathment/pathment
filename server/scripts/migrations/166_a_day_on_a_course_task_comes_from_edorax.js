/**
 * Migration: 166_a_day_on_a_course_task_comes_from_edorax
 *
 * Let a day on a task say where it came from.
 *
 * `task_progress_entries` is one row per task per day — what the mentee did
 * that day — and until now every row was typed by the mentee. A course task
 * is different: the mentee does the work on Edorax, which already records
 * the day (active time, chapters finished, what each sitting was spent on),
 * and asking them to type it again is asking for a worse copy of something
 * we can read.
 *
 * `source` tells the two apart. It matters beyond bookkeeping:
 *   - a synced day must not be editable or deletable by the mentee, because
 *     it is a record of what happened rather than their account of it;
 *   - the mentor's timeline marks it, so nobody reads "48 minutes" as a
 *     self-report when it is measured;
 *   - re-syncing updates its own rows and never touches a typed one.
 *
 * `external_ref` holds the Edorax enrollment the day came from, so a task
 * re-enrolled on a different seat cannot silently blend two histories.
 *
 * Additive, defaulted, and backfilled to 'mentee' because that is what every
 * existing row is. Reversible.
 *
 * Run:      node server/scripts/migrations/166_a_day_on_a_course_task_comes_from_edorax.js [--dry-run]
 * Rollback: node server/scripts/migrations/166_a_day_on_a_course_task_comes_from_edorax.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 166${dryRun ? ' (dry run)' : ''}`);

  const [[{ count }]] = await sequelize.query(
    'SELECT COUNT(*)::int AS count FROM task_progress_entries',
  );
  console.log(`  · ${count} existing day(s), all of them typed by a mentee`);
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query(`
    ALTER TABLE task_progress_entries
      ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'mentee',
      ADD COLUMN IF NOT EXISTS external_ref VARCHAR(255)`);
  console.log('  ✓ source and external_ref added');

  // "Show me the synced days for this task" is the timeline's own question.
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS task_progress_entries_source_idx
      ON task_progress_entries (assigned_task_id, source)`);
  console.log('  ✓ index added');
  console.log('✅ Migration 166 complete');
}

async function down() {
  console.log('▶ Rolling back migration 166');
  // The synced rows go with the column that marked them: they are a copy of
  // what Edorax holds, re-readable at any time, and leaving them behind
  // unmarked would turn measured days into apparent self-reports.
  const [, meta] = await sequelize.query(
    "DELETE FROM task_progress_entries WHERE source = 'edorax'",
  );
  console.log(`  ✓ ${meta.rowCount} synced day(s) removed`);
  await sequelize.query('DROP INDEX IF EXISTS task_progress_entries_source_idx');
  await sequelize.query(`
    ALTER TABLE task_progress_entries
      DROP COLUMN IF EXISTS source,
      DROP COLUMN IF EXISTS external_ref`);
  console.log('  ✓ columns dropped');
  console.log('✅ Rollback 166 complete');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const isRollback = args.some((a) => a === '--rollback' || a === '-r');
  (async () => {
    try { await (isRollback ? down() : up({ dryRun: args.includes('--dry-run') })); process.exit(0); }
    catch (e) { console.error('❌ Migration failed:', e.message); process.exit(1); }
  })();
}

module.exports = { up, down };
