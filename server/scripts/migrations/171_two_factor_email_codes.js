/**
 * Migration: 171_two_factor_email_codes
 *
 * The secure 2FA reset (twoFactorResetService): when a platform support admin
 * or a workspace admin resets somebody's two-step verification, the account
 * does NOT drop to password-only. It moves to email codes until its owner sets
 * up an authenticator app again.
 *
 *   users.two_factor_method   NULL  = the authenticator app (every account today)
 *                             'email' = a 6-digit code is emailed at each sign-in
 *   two_factor_email_codes    one row per code sent: only the SHA-256 of the
 *                             code (with the user id) is stored, it expires in
 *                             10 minutes, is spent once, and counts wrong
 *                             attempts so it cannot be guessed.
 *
 * Accounts are global (not workspace-owned), like sign_in_link_tokens, so the
 * table carries no organization_id.
 *
 * Additive and nullable: the column defaults to NULL, which is exactly today's
 * behaviour, so the old code keeps working while this runs. Safe to run twice.
 * Reversible.
 *
 * Run:      node server/scripts/migrations/171_two_factor_email_codes.js [--dry-run]
 * Rollback: node server/scripts/migrations/171_two_factor_email_codes.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 171${dryRun ? ' (dry run)' : ''}`);
  console.log('  · adds users.two_factor_method (nullable, no existing row changes)');
  console.log('  · creates two_factor_email_codes (new table)');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_method VARCHAR(10)');
  console.log('  ✓ users.two_factor_method added');

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS two_factor_email_codes (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash VARCHAR(128) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      used_at TIMESTAMPTZ,
      requested_ip VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS two_factor_email_codes_user_created
      ON two_factor_email_codes (user_id, created_at DESC)`);
  console.log('  ✓ two_factor_email_codes created');
  console.log('✅ Migration 171 complete');
}

async function down() {
  console.log('▶ Rolling back migration 171');
  await sequelize.query('DROP TABLE IF EXISTS two_factor_email_codes');
  console.log('  ✓ two_factor_email_codes dropped');
  await sequelize.query('ALTER TABLE users DROP COLUMN IF EXISTS two_factor_method');
  console.log('  ✓ users.two_factor_method dropped');
  console.log('✅ Rollback 171 complete');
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
