/**
 * Migration: 172_program_picture
 *
 * A program can have one picture, shown beside its name wherever the name
 * appears (programPictureService). NULL = no picture, which is every program
 * today; the screens draw the program's initials instead.
 *
 * Run this BEFORE the code that needs it: the Program model selects the
 * column, so on an unmigrated database every program query fails.
 *
 * Additive and nullable, no existing row changes. Safe to run twice.
 * Reversible; rolling back forgets which pictures were set (the files stay in
 * Cloudinary).
 *
 * Run:      node server/scripts/migrations/172_program_picture.js [--dry-run]
 * Rollback: node server/scripts/migrations/172_program_picture.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 172${dryRun ? ' (dry run)' : ''}`);
  console.log('  · adds programs.picture_url (nullable, no existing row changes)');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query('ALTER TABLE programs ADD COLUMN IF NOT EXISTS picture_url TEXT');
  console.log('  ✓ programs.picture_url added');
  console.log('✅ Migration 172 complete');
}

async function down() {
  console.log('▶ Rolling back migration 172');
  await sequelize.query('ALTER TABLE programs DROP COLUMN IF EXISTS picture_url');
  console.log('  ✓ programs.picture_url dropped');
  console.log('✅ Rollback 172 complete');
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
