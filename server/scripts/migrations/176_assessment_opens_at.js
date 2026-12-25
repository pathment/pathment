/**
 * Migration: 176_assessment_opens_at
 *
 * An intake can say when its assessment opens. Before then the applicant's
 * private link shows a countdown and the server neither sends the questions
 * nor starts an attempt (utils/assessmentWindow, publicIntakeService).
 * NULL = open as soon as they have the link, which is every intake today.
 *
 * Run this BEFORE the code that needs it: the Cohort model selects the column,
 * so on an unmigrated database every intake query fails.
 *
 * Additive and nullable, no existing row changes. Safe to run twice.
 * Reversible; rolling back forgets the opening times that were set.
 *
 * Run:      node server/scripts/migrations/176_assessment_opens_at.js [--dry-run]
 * Rollback: node server/scripts/migrations/176_assessment_opens_at.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 176${dryRun ? ' (dry run)' : ''}`);
  console.log('  · adds cohorts.assessment_opens_at (nullable, no existing row changes)');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query('ALTER TABLE cohorts ADD COLUMN IF NOT EXISTS assessment_opens_at TIMESTAMPTZ');
  console.log('  ✓ cohorts.assessment_opens_at added');
  console.log('✅ Migration 176 complete');
}

async function down() {
  console.log('▶ Rolling back migration 176');
  await sequelize.query('ALTER TABLE cohorts DROP COLUMN IF EXISTS assessment_opens_at');
  console.log('  ✓ cohorts.assessment_opens_at dropped');
  console.log('✅ Rollback 176 complete');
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
