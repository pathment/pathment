/**
 * Migration: 169_an_assessment_can_be_shared_for_preview
 *
 * Let an admin share a read-only preview of an assessment with someone who has
 * no Pathment account (a partner, a translator, a reviewer), and switch that
 * link off again.
 *
 *   - `assessments.preview_share_token` is the secret in the link. It is made
 *     the first time sharing is turned on and kept when it is turned off, so
 *     turning it back on revives the same link. "New link" replaces it, which
 *     kills every copy of the old one. Null until first shared.
 *   - `assessments.preview_share_enabled` is the switch. False for every
 *     existing row, so nothing is shared by this migration.
 *
 * The link shows the applicant's view only (assessmentService.sanitizeForApplicant):
 * no points, no correct answers, no rubrics.
 *
 * Additive, nullable or defaulted, no backfill. Safe to run twice. Reversible.
 *
 * Run:      node server/scripts/migrations/169_an_assessment_can_be_shared_for_preview.js [--dry-run]
 * Rollback: node server/scripts/migrations/169_an_assessment_can_be_shared_for_preview.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 169${dryRun ? ' (dry run)' : ''}`);

  const [[{ assessments }]] = await sequelize.query('SELECT COUNT(*)::int AS assessments FROM assessments');
  console.log(`  · ${assessments} assessment(s) gain a share switch, all off`);
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query(`
    ALTER TABLE assessments
      ADD COLUMN IF NOT EXISTS preview_share_token VARCHAR(64),
      ADD COLUMN IF NOT EXISTS preview_share_enabled BOOLEAN NOT NULL DEFAULT false`);
  console.log('  ✓ assessments.preview_share_token and preview_share_enabled added');

  await sequelize.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS assessments_preview_share_token_key
      ON assessments (preview_share_token)
      WHERE preview_share_token IS NOT NULL`);
  console.log('  ✓ unique index on preview_share_token added');
  console.log('✅ Migration 169 complete');
}

async function down() {
  console.log('▶ Rolling back migration 169');
  await sequelize.query('DROP INDEX IF EXISTS assessments_preview_share_token_key');
  await sequelize.query(`
    ALTER TABLE assessments
      DROP COLUMN IF EXISTS preview_share_token,
      DROP COLUMN IF EXISTS preview_share_enabled`);
  console.log('  ✓ columns and index dropped');
  console.log('✅ Rollback 169 complete');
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
