/**
 * Move every mentee of some standing clans into another standing clan, with
 * their work, progress and history. See src/services/clanMergeService.js for
 * exactly what moves and why.
 *
 *   node scripts/merge-clans-into-clan.js --to <clanId> --from <clanId>,<clanId> --dry
 *   node scripts/merge-clans-into-clan.js --to <clanId> --from <clanId>,<clanId> --yes
 *
 * --dry          do the whole run inside a transaction and roll it back
 * --yes          required to write
 * --no-mentors   do not add the source clans' mentors to the target as co-mentors
 *
 * Re-runnable: anyone already moved and anything already copied is skipped.
 * Writes a JSON report (with the previous membership and task states) next to
 * the working directory, for the record and for a manual undo.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : null;
}

async function main() {
  const toClanId = arg('to');
  const fromClanIds = (arg('from') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const dry = process.argv.includes('--dry');
  const withMentors = !process.argv.includes('--no-mentors');
  if (!toClanId || !fromClanIds.length) throw new Error('Usage: --to <clanId> --from <id,id,...> (--dry | --yes)');
  if (!dry && !process.argv.includes('--yes')) throw new Error('Refusing to write without --yes (use --dry to preview)');

  const { sequelize, models } = require('../src/db');
  const { runWithRequestContext } = require('../src/utils/auditContext');
  const clanMerge = require('../src/services/clanMergeService');

  const target = await models.Clan.findByPk(toClanId, { attributes: ['id', 'organizationId'], skipOrganizationScope: true });
  if (!target) throw new Error('Target clan not found');
  const organization = await models.Organization.findByPk(target.organizationId, { attributes: ['id', 'slug'] });

  // Run inside the clan's own workspace so every ORM read and write is scoped to it.
  const report = await runWithRequestContext(
    { organizationId: organization.id, organizationSlug: organization.slug, workspaceJob: true },
    async () => {
      const p = await clanMerge.plan({ fromClanIds, toClanId });
      console.log(`▶ ${dry ? 'DRY RUN — nothing will be kept' : 'Merging'}: ${p.fromClans.map((c) => c.name).join(' + ')} → ${p.toClan.name}`);
      console.log(`  ${p.mentees.length} mentees, ${withMentors ? p.mentors.length : 0} mentors to add as co-mentors`);
      return clanMerge.merge({ fromClanIds, toClanId, dry, withMentors, log: console.log });
    },
  );

  const sum = (k) => report.mentees.reduce((n, m) => n + (m[k] || 0), 0);
  console.log(`✔ ${report.mentees.length} moved, ${report.failed.length} failed${dry ? ' (rolled back)' : ''}`);
  console.log(`  copied: ${sum('tasks')} tasks, ${sum('submissions')} submissions, ${sum('feedback')} feedback, ${sum('files')} files, ${sum('progressEntries')} task-progress entries`);
  console.log(`  carried: ${sum('roadmaps')} roadmap progress, ${sum('logs')} daily-log days, ${sum('schedule')} schedules`);
  console.log(`  retired ${sum('cancelled')} unfinished originals in the old clans; ${sum('leftBehind')} quiz/interview/course tasks left where they were`);

  const file = path.resolve(`clan-merge-${dry ? 'dry-' : ''}${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`  report: ${file}`);
  await sequelize.close();
  if (report.failed.length) process.exitCode = 2;
}

main().catch((error) => {
  console.error('✗', error.message);
  process.exit(1);
});
