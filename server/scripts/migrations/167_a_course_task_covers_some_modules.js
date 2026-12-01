/**
 * Migration: 167_a_course_task_covers_some_modules
 *
 * Let a course task cover part of a course, and let a task be optional.
 *
 * A programme can spread one Edorax course over several weeks: week 5 takes
 * modules 01 and 04, week 6 takes 05, 06 and 08, and 02, 03 and 07 are there
 * for whoever wants them. Until now a course task always meant "the whole
 * course", and every task counted towards progress.
 *
 *   - `course_enrollments.module_scope` lists the modules a task covers, by
 *     Edorax's stable module key (with the title, for showing it). Null means
 *     the whole course, which is what every existing row is.
 *   - `course_enrollments.module_progress` caches each covered module's state
 *     from the last sync, so the task page can say which part is done.
 *   - `assigned_tasks.is_optional` marks work that is shown but not required.
 *     courseService completes it like any task; taskService leaves it out of
 *     the progress bar. False for every existing row.
 *
 * Several tasks on one course share the learner's single Edorax seat, so
 * "who else holds this seat" is a lookup by course and learner: indexed.
 *
 * Additive, nullable or defaulted, no backfill needed. Safe to run twice.
 * Reversible.
 *
 * Run:      node server/scripts/migrations/167_a_course_task_covers_some_modules.js [--dry-run]
 * Rollback: node server/scripts/migrations/167_a_course_task_covers_some_modules.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 167${dryRun ? ' (dry run)' : ''}`);

  const [[{ tasks }]] = await sequelize.query('SELECT COUNT(*)::int AS tasks FROM assigned_tasks');
  const [[{ enrollments }]] = await sequelize.query('SELECT COUNT(*)::int AS enrollments FROM course_enrollments');
  console.log(`  · ${tasks} task(s) become required, ${enrollments} course enrollment(s) cover the whole course`);
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query(`
    ALTER TABLE assigned_tasks
      ADD COLUMN IF NOT EXISTS is_optional BOOLEAN NOT NULL DEFAULT false`);
  console.log('  ✓ assigned_tasks.is_optional added');

  await sequelize.query(`
    ALTER TABLE course_enrollments
      ADD COLUMN IF NOT EXISTS module_scope JSONB,
      ADD COLUMN IF NOT EXISTS module_progress JSONB`);
  console.log('  ✓ course_enrollments.module_scope and module_progress added');

  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS course_enrollments_course_learner_idx
      ON course_enrollments (course_id, learner_email)`);
  console.log('  ✓ index on (course_id, learner_email) added');
  console.log('✅ Migration 167 complete');
}

async function down() {
  console.log('▶ Rolling back migration 167');
  await sequelize.query('DROP INDEX IF EXISTS course_enrollments_course_learner_idx');
  await sequelize.query(`
    ALTER TABLE course_enrollments
      DROP COLUMN IF EXISTS module_scope,
      DROP COLUMN IF EXISTS module_progress`);
  await sequelize.query('ALTER TABLE assigned_tasks DROP COLUMN IF EXISTS is_optional');
  console.log('  ✓ columns and index dropped');
  console.log('✅ Rollback 167 complete');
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
