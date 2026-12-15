/**
 * Migration: 173_absence_credits
 *
 * Absence credits and fines: a paid extra where a mentee has a few free absences
 * per quarter and each further missed review adds a fine the mentor collects
 * (absenceCreditLedgerService). Off everywhere until an operator turns it on for
 * a workspace AND a mentor turns it on for a clan.
 *
 *   absence_credit_settings   one clan's fine, currency, free credits, on/off
 *   absence_charges           one missed review (or the refund of one)
 *   absence_settlements       money recorded as collected or given back
 *   absence_events            activity log, append only
 *   absence_leave_requests    a mentee asking to be excused from a coming review
 *   absence_credit_limits     the highest fine a mentor may set, per currency
 *   absence_credit_requests   the workspace asking for the extra
 *
 * Also adds `absenceCredits: false` to every plan's features. The operator
 * console only accepts feature keys a plan row knows (platformBillingService
 * _knownKeys), so without it the extra could never be switched on.
 *
 * Additive: new tables, and one key on plans that does not have it. A plan that
 * already has the key keeps its value. Safe to run twice.
 *
 * Rollback drops the tables, and refuses while they hold any charge or payment:
 * that is a record of people's money. `--rollback --force` drops it anyway.
 *
 * Run:      node server/scripts/migrations/173_absence_credits.js [--dry-run]
 * Rollback: node server/scripts/migrations/173_absence_credits.js --rollback [--force]
 */
const sequelize = require('./_db');

const OWNED = `id UUID PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id)`;
const STAMPS = `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
const PERSON = `clan_id UUID REFERENCES clans(id) ON DELETE SET NULL,
      clan_name VARCHAR(150) NOT NULL,
      mentee_id UUID REFERENCES users(id) ON DELETE SET NULL,
      mentee_name VARCHAR(200) NOT NULL`;

const TABLES = [
  ['absence_credit_settings', `
      ${OWNED},
      clan_id UUID REFERENCES clans(id) ON DELETE SET NULL,
      enabled BOOLEAN NOT NULL DEFAULT false,
      fine_minor INTEGER NOT NULL CHECK (fine_minor > 0),
      currency VARCHAR(3) NOT NULL,
      free_credits INTEGER NOT NULL DEFAULT 2 CHECK (free_credits >= 0),
      started_on DATE NOT NULL,
      active_since TIMESTAMPTZ NOT NULL,
      active_from_date DATE NOT NULL,
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      ${STAMPS}`],
  ['absence_charges', `
      ${OWNED},
      ${PERSON},
      session_id UUID REFERENCES cohort_review_sessions(id) ON DELETE SET NULL,
      session_date DATE NOT NULL,
      quarter VARCHAR(7) NOT NULL,
      kind VARCHAR(10) NOT NULL CHECK (kind IN ('absence', 'refund')),
      status VARCHAR(10) NOT NULL CHECK (status IN ('covered', 'open', 'settled', 'waived', 'reversed')),
      active BOOLEAN NOT NULL DEFAULT true,
      amount_minor INTEGER NOT NULL,
      price_minor INTEGER NOT NULL CHECK (price_minor > 0),
      currency VARCHAR(3) NOT NULL,
      refund_of_id UUID,
      settlement_id UUID,
      reason VARCHAR(300),
      closed_at TIMESTAMPTZ,
      ${STAMPS},
      CONSTRAINT absence_charges_amount_sign CHECK (
        (kind = 'refund' AND amount_minor < 0) OR
        (kind = 'absence' AND amount_minor >= 0 AND (status <> 'covered' OR amount_minor = 0)))`],
  ['absence_settlements', `
      ${OWNED},
      ${PERSON},
      amount_minor INTEGER NOT NULL,
      currency VARCHAR(3) NOT NULL,
      method VARCHAR(20) NOT NULL,
      items JSONB NOT NULL DEFAULT '[]'::jsonb,
      request_key VARCHAR(64) NOT NULL,
      recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
      undone_at TIMESTAMPTZ,
      undone_by UUID REFERENCES users(id) ON DELETE SET NULL,
      ${STAMPS}`],
  ['absence_events', `
      ${OWNED},
      clan_id UUID REFERENCES clans(id) ON DELETE SET NULL,
      clan_name VARCHAR(150),
      mentee_id UUID REFERENCES users(id) ON DELETE SET NULL,
      mentee_name VARCHAR(200),
      actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
      actor_name VARCHAR(200),
      type VARCHAR(40) NOT NULL,
      text VARCHAR(500) NOT NULL,
      charge_id UUID,
      settlement_id UUID,
      amount_minor INTEGER,
      currency VARCHAR(3),
      ${STAMPS}`],
  ['absence_leave_requests', `
      ${OWNED},
      clan_id UUID NOT NULL REFERENCES clans(id) ON DELETE CASCADE,
      mentee_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_date DATE NOT NULL,
      reason VARCHAR(500) NOT NULL,
      status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
      decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
      decided_at TIMESTAMPTZ,
      ${STAMPS}`],
  ['absence_credit_limits', `
      ${OWNED},
      currency VARCHAR(3) NOT NULL,
      max_fine_minor INTEGER NOT NULL CHECK (max_fine_minor > 0),
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      ${STAMPS}`],
  ['absence_credit_requests', `
      ${OWNED},
      status VARCHAR(10) NOT NULL CHECK (status IN ('requested', 'confirmed', 'declined', 'active', 'ended')),
      requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
      requested_at TIMESTAMPTZ NOT NULL,
      confirmed_by UUID REFERENCES users(id) ON DELETE SET NULL,
      confirmed_at TIMESTAMPTZ,
      ${STAMPS}`],
];

// Names and columns match src/models/scheduling/AbsenceCredits.js.
const INDEXES = [
  'UNIQUE INDEX IF NOT EXISTS absence_credit_settings_org_clan_uniq ON absence_credit_settings (organization_id, clan_id)',
  // One active charge per person per review, whatever the code above it does.
  "UNIQUE INDEX IF NOT EXISTS absence_charges_one_per_review ON absence_charges (organization_id, session_id, mentee_id) WHERE kind = 'absence' AND active = true",
  'INDEX IF NOT EXISTS absence_charges_org_clan_person ON absence_charges (organization_id, clan_id, mentee_id, status)',
  'INDEX IF NOT EXISTS absence_charges_org_mentee ON absence_charges (organization_id, mentee_id)',
  'INDEX IF NOT EXISTS absence_charges_refund_of ON absence_charges (refund_of_id)',
  'UNIQUE INDEX IF NOT EXISTS absence_settlements_org_request_uniq ON absence_settlements (organization_id, request_key)',
  'INDEX IF NOT EXISTS absence_settlements_org_clan_person ON absence_settlements (organization_id, clan_id, mentee_id)',
  'INDEX IF NOT EXISTS absence_events_org_created ON absence_events (organization_id, created_at)',
  'INDEX IF NOT EXISTS absence_events_org_clan_person ON absence_events (organization_id, clan_id, mentee_id)',
  "UNIQUE INDEX IF NOT EXISTS absence_leave_one_per_review ON absence_leave_requests (organization_id, clan_id, mentee_id, session_date) WHERE status IN ('pending', 'approved', 'declined')",
  'INDEX IF NOT EXISTS absence_leave_org_clan_status ON absence_leave_requests (organization_id, clan_id, status)',
  'UNIQUE INDEX IF NOT EXISTS absence_credit_limits_org_currency_uniq ON absence_credit_limits (organization_id, currency)',
  'UNIQUE INDEX IF NOT EXISTS absence_credit_requests_org_uniq ON absence_credit_requests (organization_id)',
];

async function up({ db = sequelize, dryRun = false } = {}) {
  console.log(`▶ Migration 173${dryRun ? ' (dry run)' : ''}`);
  const [[{ count }]] = await db.query("SELECT COUNT(*)::int AS count FROM plans WHERE NOT (COALESCE(features, '{}'::jsonb) ? 'absenceCredits')");
  console.log(`  · creates ${TABLES.length} absence_* tables; adds absenceCredits: false to ${count} plan(s)`);
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await db.transaction(async (transaction) => {
    for (const [table, columns] of TABLES) {
      await db.query(`CREATE TABLE IF NOT EXISTS ${table} (${columns})`, { transaction });
      await db.query(`CREATE INDEX IF NOT EXISTS ${table}_organization_idx ON ${table} (organization_id)`, { transaction });
    }
    for (const index of INDEXES) await db.query(`CREATE ${index}`, { transaction });
    await db.query(
      `UPDATE plans SET features = COALESCE(features, '{}'::jsonb) || '{"absenceCredits": false}'::jsonb, updated_at = NOW()
        WHERE NOT (COALESCE(features, '{}'::jsonb) ? 'absenceCredits')`, { transaction });
  });
  console.log('✅ Migration 173 complete');
}

async function down({ db = sequelize, force = false } = {}) {
  console.log('▶ Rolling back migration 173');
  if (!force) {
    for (const table of ['absence_charges', 'absence_settlements']) {
      const [[{ present }]] = await db.query(`SELECT to_regclass('${table}') IS NOT NULL AS present`);
      if (!present) continue;
      const [[{ count }]] = await db.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
      if (count) throw new Error(`${table} holds ${count} record(s) of people's money. Export them first, then pass --force.`);
    }
  }
  await db.transaction(async (transaction) => {
    for (const [table] of [...TABLES].reverse()) await db.query(`DROP TABLE IF EXISTS ${table}`, { transaction });
    await db.query("UPDATE plans SET features = features - 'absenceCredits', updated_at = NOW() WHERE features ? 'absenceCredits'", { transaction });
  });
  console.log('✅ Rollback 173 complete');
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
