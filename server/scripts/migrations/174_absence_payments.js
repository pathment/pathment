/**
 * Migration: 174_absence_payments
 *
 * Lets a mentee send proof that they paid their absence fines, for a mentor to
 * confirm (absencePaymentService). Pathment still takes no money itself.
 *
 *   absence_credit_settings.payment_accounts   where this clan's mentees send the money
 *   absence_credit_settings.payment_note       a line shown with them
 *   absence_payments                           one transfer a mentee says they made
 *
 * Additive: two columns and one new table. Safe to run twice, and safe to run
 * before the code that needs it.
 *
 * Rollback drops them, and refuses while any payment was sent: that is a record
 * of people's money. `--rollback --force` drops it anyway.
 *
 * Run:      node server/scripts/migrations/174_absence_payments.js [--dry-run]
 * Rollback: node server/scripts/migrations/174_absence_payments.js --rollback [--force]
 */
const sequelize = require('./_db');

const TABLE = `CREATE TABLE IF NOT EXISTS absence_payments (
      id UUID PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id),
      clan_id UUID REFERENCES clans(id) ON DELETE SET NULL,
      clan_name VARCHAR(150) NOT NULL,
      mentee_id UUID REFERENCES users(id) ON DELETE SET NULL,
      mentee_name VARCHAR(200) NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      currency VARCHAR(3) NOT NULL,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      paid_to VARCHAR(80),
      reference VARCHAR(60) NOT NULL,
      reference_key VARCHAR(60) NOT NULL,
      proof_public_id VARCHAR(255),
      proof_format VARCHAR(10),
      proof_hash VARCHAR(64) NOT NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'confirmed', 'rejected', 'withdrawn', 'undone')),
      reason VARCHAR(300),
      settlement_id UUID,
      request_key VARCHAR(64) NOT NULL,
      decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;

// Names and columns match src/models/scheduling/AbsenceCredits.js.
const INDEXES = [
  // One transfer pays once, whoever sends it.
  "UNIQUE INDEX IF NOT EXISTS absence_payments_one_per_reference ON absence_payments (organization_id, reference_key) WHERE status IN ('waiting', 'confirmed')",
  "UNIQUE INDEX IF NOT EXISTS absence_payments_one_waiting ON absence_payments (organization_id, clan_id, mentee_id) WHERE status = 'waiting'",
  'UNIQUE INDEX IF NOT EXISTS absence_payments_org_request_uniq ON absence_payments (organization_id, request_key)',
  'INDEX IF NOT EXISTS absence_payments_org_clan_status ON absence_payments (organization_id, clan_id, status)',
  'INDEX IF NOT EXISTS absence_payments_organization_idx ON absence_payments (organization_id)',
];

async function up({ db = sequelize, dryRun = false } = {}) {
  console.log(`▶ Migration 174${dryRun ? ' (dry run)' : ''}`);
  console.log('  · creates absence_payments; adds payment_accounts and payment_note to absence_credit_settings');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }
  await db.transaction(async (transaction) => {
    await db.query("ALTER TABLE absence_credit_settings ADD COLUMN IF NOT EXISTS payment_accounts JSONB NOT NULL DEFAULT '[]'::jsonb", { transaction });
    await db.query('ALTER TABLE absence_credit_settings ADD COLUMN IF NOT EXISTS payment_note VARCHAR(300)', { transaction });
    await db.query(TABLE, { transaction });
    for (const index of INDEXES) await db.query(`CREATE ${index}`, { transaction });
  });
  console.log('✅ Migration 174 complete');
}

async function down({ db = sequelize, force = false } = {}) {
  console.log('▶ Rolling back migration 174');
  const [[{ present }]] = await db.query("SELECT to_regclass('absence_payments') IS NOT NULL AS present");
  if (present && !force) {
    const [[{ count }]] = await db.query('SELECT COUNT(*)::int AS count FROM absence_payments');
    if (count) throw new Error(`absence_payments holds ${count} record(s) of people's money. Export them first, then pass --force.`);
  }
  await db.transaction(async (transaction) => {
    await db.query('DROP TABLE IF EXISTS absence_payments', { transaction });
    await db.query('ALTER TABLE IF EXISTS absence_credit_settings DROP COLUMN IF EXISTS payment_accounts, DROP COLUMN IF EXISTS payment_note', { transaction });
  });
  console.log('✅ Rollback 174 complete');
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
