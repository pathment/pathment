/**
 * Migration: 165_an_applicants_older_links_still_open
 *
 * Let an application accept the last few private links it issued, not only
 * the newest one.
 *
 * `applications.access_token_hash` is a single column, and every send
 * overwrote it: applying emails a link, the assessment email mints another,
 * "resend my link" a third. Each one silently killed the previous, so an
 * applicant who clicked the link in their "Application received" email after
 * the assessment email had gone out landed on "This link is not valid" — with
 * no way back, because the resume path refuses anyone already accepted.
 *
 * Only a hash is ever stored, so the old link cannot be re-sent: it has to be
 * remembered. `access_token_hashes` keeps the recent ones (newest first, five
 * at most) and the lookup accepts any of them; `access_token_hash` stays as
 * the current one so nothing that reads it has to change. Expiry is still the
 * row's single `access_token_expires_at`, which each new link extends — these
 * are one person's links to their own application, so the newest one setting
 * the horizon is the behaviour you want.
 *
 * Additive and backfilled from what is already there, so the links in people's
 * inboxes right now keep working. Reversible: the column goes, and the current
 * hash was never moved out of its own column.
 *
 * Run:      node server/scripts/migrations/165_an_applicants_older_links_still_open.js [--dry-run]
 * Rollback: node server/scripts/migrations/165_an_applicants_older_links_still_open.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 165${dryRun ? ' (dry run)' : ''}`);

  const [[{ count }]] = await sequelize.query(
    "SELECT COUNT(*)::int AS count FROM applications WHERE access_token_hash IS NOT NULL",
  );
  console.log(`  · ${count} application(s) hold a live link to carry over`);
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query(`
    ALTER TABLE applications
      ADD COLUMN IF NOT EXISTS access_token_hashes JSONB NOT NULL DEFAULT '[]'::jsonb`);
  console.log('  ✓ access_token_hashes added');

  // Containment lookups ("is this hash one of yours?") need a GIN index or
  // they are a sequential scan of every application on a public endpoint.
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS applications_access_token_hashes_idx
      ON applications USING GIN (access_token_hashes)`);
  console.log('  ✓ index added');

  const [, meta] = await sequelize.query(`
    UPDATE applications
       SET access_token_hashes = jsonb_build_array(access_token_hash)
     WHERE access_token_hash IS NOT NULL
       AND access_token_hashes = '[]'::jsonb`);
  console.log(`  ✓ ${meta.rowCount} carried over`);
  console.log('✅ Migration 165 complete');
}

async function down() {
  console.log('▶ Rolling back migration 165');
  await sequelize.query('DROP INDEX IF EXISTS applications_access_token_hashes_idx');
  await sequelize.query('ALTER TABLE applications DROP COLUMN IF EXISTS access_token_hashes');
  console.log('  ✓ column and index dropped (access_token_hash is untouched)');
  console.log('✅ Rollback 165 complete');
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
