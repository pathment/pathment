/**
 * Migration: 170_clan_moves
 *
 * A record of every "move these clans' mentees into that clan" run from the
 * handover pool (clanMoveService).
 *
 * A move carries each mentee's work, submissions and history across, one
 * mentee per transaction, so a big clan takes longer than a web request is
 * allowed to: it runs in the background and this row is what the screen
 * watches. It is also the history — who moved whom, from where to where, and
 * what came across — and the previous state of every membership and task it
 * changed (`report.backup`), which is what a by-hand undo would need.
 *
 *   status    running | done | failed   (a plain string, like the pool's)
 *   progress  { done, total }            updated after every mentee
 *   report    the clanMergeService report, written when it finishes
 *
 * Additive: a new table, nothing existing changes. Safe to run twice. Reversible.
 *
 * Run:      node server/scripts/migrations/170_clan_moves.js [--dry-run]
 * Rollback: node server/scripts/migrations/170_clan_moves.js --rollback
 */
const sequelize = require('./_db');

async function up({ dryRun = false } = {}) {
  console.log(`▶ Migration 170${dryRun ? ' (dry run)' : ''}`);
  console.log('  · creates clan_moves (new table, no existing rows touched)');
  if (dryRun) { console.log('  (dry run — nothing written)'); return; }

  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS clan_moves (
      id UUID PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id),
      program_id UUID REFERENCES programs(id) ON DELETE SET NULL,
      from_clan_ids UUID[] NOT NULL DEFAULT '{}',
      to_clan_id UUID REFERENCES clans(id) ON DELETE SET NULL,
      mentee_ids UUID[],
      with_mentors BOOLEAN NOT NULL DEFAULT true,
      status VARCHAR(20) NOT NULL DEFAULT 'running',
      progress JSONB NOT NULL DEFAULT '{}'::jsonb,
      report JSONB,
      error TEXT,
      started_by UUID REFERENCES users(id) ON DELETE SET NULL,
      finished_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  console.log('  ✓ clan_moves created');

  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS clan_moves_org_created
      ON clan_moves (organization_id, created_at DESC)`);
  await sequelize.query(`
    CREATE INDEX IF NOT EXISTS clan_moves_org_target_status
      ON clan_moves (organization_id, to_clan_id, status)`);
  console.log('  ✓ indexes added');
  console.log('✅ Migration 170 complete');
}

async function down() {
  console.log('▶ Rolling back migration 170');
  await sequelize.query('DROP TABLE IF EXISTS clan_moves');
  console.log('  ✓ clan_moves dropped');
  console.log('✅ Rollback 170 complete');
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
