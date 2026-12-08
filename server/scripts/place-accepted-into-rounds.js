/**
 * Put every accepted applicant into the selection round their intake feeds,
 * with their level's work, where an earlier version left them outside it.
 *
 * Accepted applicants were lost in four ways, all fixed in
 * `poolAutomationService.placeIntoPoolClan` and its callers:
 *   - their level was not "confirmed" (the review disagreed with their own
 *     pick), so placement refused them and nothing retried;
 *   - registering with the round on the invitation made a bare membership,
 *     with no level, no selection record and no work;
 *   - a level change after joining crashed on the round's records;
 *   - attaching a round to an intake took nobody already accepted.
 *
 * This runs the fixed placement for every accepted applicant of every intake
 * that feeds a round, in every workspace. It goes through the same code path
 * an accept does, so a healed candidate is indistinguishable from a new one,
 * and that path is idempotent: people already placed are left as they are,
 * and somebody an admin took out of a round is not put back.
 *
 * Applicants with no account yet are skipped; they are placed when they
 * register. Work is handed out (and emailed) as it is on accept.
 *
 * Run:        node server/scripts/place-accepted-into-rounds.js
 * Dry run:    node server/scripts/place-accepted-into-rounds.js --dry
 */
require('dotenv').config();

const { Op } = require('sequelize');
const { models, sequelize } = require('../src/db');
const { forEachWorkspace } = require('../src/utils/workspaceExecution');
const automation = require('../src/services/poolAutomationService');

async function main() {
  const dry = process.argv.includes('--dry');
  console.log(`▶ Placing accepted applicants into their intake's round${dry ? ' (dry run, nothing will be written)' : ''}`);
  const totals = { considered: 0, missing: 0, placed: 0, skipped: {} };

  await forEachWorkspace(async (organization) => {
    const intakes = await models.Cohort.findAll({
      where: { poolClanId: { [Op.ne]: null } }, attributes: ['id', 'name', 'poolClanId'],
    });
    for (const intake of intakes) {
      const applications = await models.Application.findAll({
        where: { cohortId: intake.id, status: 'accepted' }, attributes: ['id', 'email', 'userId', 'level'],
      });
      let missing = 0;
      for (const application of applications) {
        totals.considered += 1;
        const user = application.userId
          ? { id: application.userId }
          : await models.User.findOne({ where: { email: (application.email || '').trim().toLowerCase() }, attributes: ['id'] });
        const live = user && await models.ClanMembership.findOne({
          where: { clanId: intake.poolClanId, userId: user.id, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
          attributes: ['id', 'level'],
        });
        const record = live && await models.PoolMember.findOne({
          where: { clanId: intake.poolClanId, userId: user.id }, attributes: ['id'],
        });
        // Fully in: a live membership at their level, with a selection record.
        // Anything less is what this repairs (placement re-checks the work).
        if (live && record && (!application.level || live.level === application.level)) continue;
        missing += 1;
        if (dry) continue;
        const out = await automation.safely(`place ${application.id}`, () => automation.placeIntoPoolClan(application.id));
        if (out?.placed) totals.placed += 1;
        else totals.skipped[out?.reason || 'failed'] = (totals.skipped[out?.reason || 'failed'] || 0) + 1;
      }
      totals.missing += missing;
      if (missing) console.log(`  [${organization.slug}] ${intake.name}: ${missing} of ${applications.length} accepted not fully in the round`);
    }
  });

  console.log(`✔ ${totals.considered} accepted applicants checked, ${totals.missing} not fully in their round`);
  if (!dry) {
    console.log(`  placed ${totals.placed}`);
    for (const [reason, n] of Object.entries(totals.skipped)) console.log(`  skipped ${n}: ${reason}`);
  }
}

main()
  .catch((error) => { console.error('✖', error.message); process.exitCode = 1; })
  .finally(() => sequelize.close());
