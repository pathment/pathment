/**
 * Set the co-mentors of some standing clans to an agreed list (Dec 2026).
 *
 *   node scripts/set-standing-co-mentors.js          # preview, writes nothing
 *   node scripts/set-standing-co-mentors.js --yes    # apply
 *
 * For each clan below: every active co-mentor NOT on its list is removed
 * (clanService.removeMember, which also revokes any IAM co-mentor grant), and
 * everyone on the list who is not already a co-mentor there is added
 * (clanService.addMember). Leads are not touched, and nobody's place in any
 * OTHER clan changes. The removed co-mentors' unfinished tasks in that clan go
 * to the clan's lead mentor, as a clan move already does, so no review is left
 * with somebody who can no longer open it.
 *
 * Re-runnable: a second run finds nothing to do. Writes a JSON report of every
 * change next to the working directory, for the record and a manual undo.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');

const WORKSPACE_ID = '6e85b7c7-dc3d-4268-a90c-bf5ca9975538';

// Clan name → the co-mentors it should have (user ids, so no name is guessed at run time).
const PLAN = [
  { clan: 'Mighty Scripts Clan 2026 · Standing', coMentors: {
    '26bf383b': 'Muhammad Anas Khan', '0fa66bd2': 'Toqeer Zia' } },
  { clan: 'Witty Webhooks Clan 2026 · Standing', coMentors: {
    'a600db62': 'Shaheer Amjad', '7eb82ada': 'Muhammad Asad' } },
  { clan: 'Viral Loop Clan 2026 · Standing', coMentors: {
    '53d02d28': 'Faisal Misbah', '4d1dfcd9': 'M Hassaan Saleem' } },
  { clan: 'Happy Hash Clan 2026 · Standing', coMentors: {
    '541a0a07': 'Shafiq Ur Rehman', '43d45b6b': 'Talha Asif' } },
  { clan: 'Algorithm Avengers Clan 2026 · Standing', coMentors: {
    '57211446': 'Usama Razzaq', 'd94ca4bb': 'Muhammad Anas Yasin' } },
  { clan: 'Code Stark Clan 2026 · Standing', coMentors: {
    'e87ca774': 'ZAIN UL ABEDIN', '76a8b174': 'Muhammad Taimoor' } },
  { clan: 'Clever Complie Clan 2026 · Standing', coMentors: {
    '6dc9770a': 'Asif Raza', '7a8695a1': 'Ameer Hamza' } },
];

const DONE = ['completed', 'cancelled'];

async function main() {
  const apply = process.argv.includes('--yes');
  const { Op } = require('sequelize');
  const { sequelize, models } = require('../src/db');
  const { runWithRequestContext } = require('../src/utils/auditContext');
  const clanService = require('../src/services/clanService');

  const organization = await models.Organization.findByPk(WORKSPACE_ID, { attributes: ['id', 'slug'] });
  if (!organization) throw new Error('Workspace not found');

  const report = await runWithRequestContext(
    { organizationId: organization.id, organizationSlug: organization.slug, workspaceJob: true },
    async () => {
      // Resolve every listed id prefix to exactly one user, before changing anything.
      const users = await models.User.findAll({ attributes: ['id', 'firstName', 'lastName'] });
      const byPrefix = (prefix, label) => {
        const hits = users.filter((u) => u.id.startsWith(prefix));
        if (hits.length !== 1) throw new Error(`${label}: ${hits.length} accounts match ${prefix}`);
        return hits[0];
      };

      const steps = [];
      for (const { clan: name, coMentors } of PLAN) {
        const clans = await models.Clan.findAll({ where: { name, kind: 'standing' } });
        if (clans.length !== 1) throw new Error(`${name}: ${clans.length} standing clans have this name`);
        const clan = clans[0];
        if (!clan.leadMentorId) throw new Error(`${name}: no lead mentor to hand open tasks to`);
        const wanted = Object.entries(coMentors).map(([prefix, label]) => byPrefix(prefix, label));
        const current = await models.ClanMembership.findAll({
          where: { clanId: clan.id, role: 'co_mentor', status: 'active' }, attributes: ['userId'],
        });
        const currentIds = current.map((m) => m.userId);
        const remove = currentIds.filter((id) => !wanted.some((u) => u.id === id));
        const add = wanted.filter((u) => !currentIds.includes(u.id) && u.id !== clan.leadMentorId);
        const openTasks = remove.length ? await models.AssignedTask.count({
          where: { clanId: clan.id, mentorId: { [Op.in]: remove }, status: { [Op.notIn]: DONE } },
        }) : 0;
        steps.push({ clan, wanted, remove, add, openTasks });
      }

      const nameOf = (id) => { const u = users.find((x) => x.id === id); return u ? `${u.firstName} ${u.lastName}`.trim() : id; };
      console.log(apply ? '▶ Applying' : '▶ PREVIEW — nothing will be written (add --yes to apply)');
      for (const s of steps) {
        console.log(`\n${s.clan.name}  (lead: ${nameOf(s.clan.leadMentorId)})`);
        console.log(`  keep/add: ${s.wanted.map((u) => `${u.firstName} ${u.lastName}`.trim()).join(', ')}`);
        console.log(`  remove:   ${s.remove.map(nameOf).join(', ') || '—'}`);
        console.log(`  add:      ${s.add.map((u) => `${u.firstName} ${u.lastName}`.trim()).join(', ') || '—'}`);
        if (s.openTasks) console.log(`  ${s.openTasks} unfinished task(s) of the removed go to ${nameOf(s.clan.leadMentorId)}`);
      }
      if (!apply) return { applied: false };

      const done = [];
      for (const s of steps) {
        for (const userId of s.remove) {
          const [moved] = await models.AssignedTask.update(
            { mentorId: s.clan.leadMentorId },
            { where: { clanId: s.clan.id, mentorId: userId, status: { [Op.notIn]: DONE } } },
          );
          await clanService.removeMember(s.clan.id, userId, 'co_mentor');
          done.push({ clan: s.clan.name, clanId: s.clan.id, removed: userId, name: nameOf(userId), tasksToLead: moved });
        }
        for (const u of s.add) {
          await clanService.addMember(s.clan.id, { userId: u.id, role: 'co_mentor' });
          done.push({ clan: s.clan.name, clanId: s.clan.id, added: u.id, name: `${u.firstName} ${u.lastName}`.trim() });
        }
      }
      return { applied: true, changes: done };
    },
  );

  if (report.applied) {
    const file = path.resolve(`standing-co-mentors-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 2));
    console.log(`\n✔ ${report.changes.length} changes. Report: ${file}`);
  }
  await sequelize.close();
}

main().catch((error) => {
  console.error('✗', error.message);
  process.exit(1);
});
