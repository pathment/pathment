/**
 * Migration: 168_a_plan_id_makes_itself
 *
 * Give `plans.id` a database default, so SQL that adds a plan works everywhere.
 *
 * Migration 110 created `plans` with `id UUID DEFAULT gen_random_uuid()`, and
 * migration 157 (the November 2026 price list) relies on that: it INSERTs the
 * new plans without an id. A database whose `plans` table was built by the old
 * `db:sync` instead has no default, because Sequelize's UUIDV4 default lives in
 * the app, not the column. Staging is one such database, and 157 failed there
 * with `null value in column "id"` (rolled back, nothing changed).
 *
 * This sets the default only where it is missing. `gen_random_uuid()` is built
 * into PostgreSQL 13+, so no extension is needed. On a database that already
 * has it (production) this does nothing. Safe to run twice.
 *
 * Run before 157 on any database where 157 has not run yet.
 *
 * Run:      node server/scripts/migrations/168_a_plan_id_makes_itself.js [--dry-run]
 * Rollback: node server/scripts/migrations/168_a_plan_id_makes_itself.js --rollback
 */
const sequelize = require('./_db');

async function currentDefault() {
  const [[col]] = await sequelize.query(
    "SELECT column_default FROM information_schema.columns WHERE table_name = 'plans' AND column_name = 'id'",
  );
  return col ? col.column_default : undefined;
}

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 168${dryRun ? ' (dry run)' : ''}`);
  const before = await currentDefault();
  if (before === undefined) { console.log('  · no plans table — nothing to do'); return; }
  if (before) { console.log(`  · plans.id already defaults to ${before} — nothing to do`); return; }
  console.log('  · plans.id has no default');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }
  await sequelize.query('ALTER TABLE plans ALTER COLUMN id SET DEFAULT gen_random_uuid()');
  console.log('  ✓ plans.id now defaults to gen_random_uuid()');
  console.log('✅ Migration 168 complete');
}

async function down() {
  // Only a default this migration could have added is removed. Production had
  // it from 110, and dropping it there would break 157 and every plan insert,
  // so the rollback is deliberately a no-op unless asked explicitly.
  if (!process.argv.includes('--force-drop-default')) {
    console.log('▶ Rolling back migration 168: leaving plans.id default in place (pass --force-drop-default to remove it)');
    return;
  }
  await sequelize.query('ALTER TABLE plans ALTER COLUMN id DROP DEFAULT');
  console.log('✅ Rollback 168 complete: plans.id default removed');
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
