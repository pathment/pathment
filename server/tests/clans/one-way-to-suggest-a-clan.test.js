'use strict';

/**
 * Every screen that proposes a clan uses the same rules and shows the same
 * facts about each clan:
 *
 *   intake assignment   accepted applicants into the programme's clans
 *   round placement     selected candidates out of a selection round
 *   handover pool       mentees a mentor offered on, into another clan
 *   clan change         where a mentee asked to go / where an admin sends them
 *
 * The rules themselves are pinned in tests/unit/clan-suggest.test.js. These
 * prove each flow feeds them the right people and clans — above all that a
 * girls' clan takes girls and a boys' clan boys, everywhere.
 */

const request = require('supertest');
const app = require('../../src/index');
const { models } = require('../../src/db');
const clanAssignmentService = require('../../src/services/clanAssignmentService');
const handoverPoolService = require('../../src/services/handoverPoolService');
const clanDestinationService = require('../../src/services/clanDestinationService');
const {
  cleanDb, createAdmin, createMentor, createMentee, createProgram, createClan, authHeader,
} = require('../helpers/seed');

const person = async (email, gender, role = createMentee) => {
  const u = await role({ email, firstName: email.split('@')[0] });
  if (gender) await u.update({ gender });
  return u;
};

describe('one way to suggest a clan', () => {
  let admin, program, girls, mixed, quiet, round, leaderless;

  beforeEach(async () => {
    await cleanDb();
    await models.HandoverPoolEntry.destroy({ where: {}, force: true });
    admin = await createAdmin({ email: 'admin@test.com' });
    program = await createProgram({ createdBy: admin.id });
    const [m1, m2, m3] = await Promise.all(['m1', 'm2', 'm3'].map((n) => createMentor({ email: `${n}@test.com` })));

    // Busier than Mixed, but set as a girls' clan.
    const sisters = await Promise.all([1, 2, 3, 4, 5].map((i) => person(`sister${i}@test.com`, 'female')));
    girls = await createClan({ programId: program.id, leadMentor: m1, mentees: sisters, name: 'Girls Clan' });
    await girls.update({ tags: ['girls'] });

    mixed = await createClan({ programId: program.id, leadMentor: m2, name: 'Mixed Clan' });

    // Empty and inactive: shown, never suggested.
    quiet = await createClan({ programId: program.id, leadMentor: m3, name: 'Quiet Clan' });
    await quiet.update({ status: 'inactive' });

    // No lead mentor: shown with the problem, never suggested.
    leaderless = await models.Clan.create({ programId: program.id, name: 'Leaderless Clan', createdBy: admin.id });

    // A selection round of the same programme is not somewhere anyone is placed.
    round = await models.Clan.create({ programId: program.id, name: 'Round 1', kind: 'pool', createdBy: admin.id });
  });

  describe('intake assignment', () => {
    const cohortWith = async (applicants) => {
      const cohort = await models.Cohort.create({ programId: program.id, name: 'Intake', status: 'open', createdBy: admin.id });
      const apps = [];
      for (const [email, gender] of applicants) {
        apps.push(await models.Application.create({
          cohortId: cohort.id, firstName: email, lastName: 'X', email: `${email}@test.com`, status: 'reviewing', responses: { gender },
        }));
      }
      return { cohort, apps };
    };

    it('sends a girl to the girls\' clan and a boy to the mixed one, by default', async () => {
      const { cohort, apps } = await cohortWith([['amna', 'Female'], ['bilal', 'Male']]);
      const plan = await clanAssignmentService.previewAssignment(cohort.id, apps.map((a) => a.id), {});
      const to = Object.fromEntries(plan.rows.map((r) => [r.email, r.clanName]));
      expect(to['amna@test.com']).toBe('Girls Clan');
      expect(to['bilal@test.com']).toBe('Mixed Clan');
      expect(plan.rows.find((r) => r.email === 'amna@test.com').reason).toMatch(/Girls' clan/);
    });

    it('lists the programme\'s clans with what the screen shows, and no selection round', async () => {
      const { cohort, apps } = await cohortWith([['amna', 'female']]);
      const plan = await clanAssignmentService.previewAssignment(cohort.id, apps.map((a) => a.id), {});
      const names = plan.clans.map((c) => c.name);
      expect(names).not.toContain('Round 1');
      expect(plan.clans.find((c) => c.id === girls.id)).toMatchObject({
        audience: 'female', audienceSource: 'set', active: 5, paused: 0, seated: 5, hasLead: true, inactive: false,
      });
      expect(plan.clans.find((c) => c.id === quiet.id)).toMatchObject({ inactive: true, status: 'inactive' });
      expect(plan.clans.find((c) => c.id === leaderless.id)).toMatchObject({ problem: 'No lead mentor' });
      expect(plan.rows.map((r) => r.clanId)).not.toContain(quiet.id);
      expect(plan.rows.map((r) => r.clanId)).not.toContain(leaderless.id);
    });

    it('can be told to ignore gender', async () => {
      const { cohort, apps } = await cohortWith([['bilal', 'male'], ['omar', 'male'], ['zaid', 'male'], ['ali', 'male'], ['hamza', 'male'], ['umar', 'male']]);
      const plan = await clanAssignmentService.previewAssignment(cohort.id, apps.map((a) => a.id), { matchGender: false });
      expect(plan.rows.map((r) => r.clanName)).toContain('Girls Clan');
    });
  });

  describe('handover pool', () => {
    it('suggests the girls\' clan for a girl and never for a boy', async () => {
      const from = await createClan({ programId: program.id, leadMentor: await createMentor({ email: 'from@test.com' }), name: 'Closing' });
      const amna = await person('amna@test.com', 'female');
      const bilal = await person('bilal@test.com', 'male');
      const clanService = require('../../src/services/clanService');
      for (const m of [amna, bilal]) await clanService.addMember(from.id, { userId: m.id, role: 'mentee' });
      for (const m of [amna, bilal]) {
        const res = await request(app).post('/api/handover-pool/push').set('Authorization', authHeader(admin))
          .send({ menteeId: m.id, clanId: from.id, reason: 'mentor_leaving' });
        expect([200, 201]).toContain(res.status);
      }

      const { suggestions } = await handoverPoolService.suggest(admin);
      const to = Object.fromEntries(suggestions.map((s) => [s.menteeId, s.toClanName]));
      expect(to[amna.id]).toBe('Girls Clan');
      expect(to[bilal.id]).toBe('Mixed Clan');
      expect(suggestions.find((s) => s.menteeId === amna.id).fit).toMatchObject({ gender: 'match' });

      const clans = await handoverPoolService.claimableClans(admin);
      expect(clans.find((c) => c.id === girls.id)).toMatchObject({ audience: 'female', activeMentees: 5, available: true });
    });
  });

  describe('clan change', () => {
    it('does not suggest a girls\' clan for a boy, and says why', async () => {
      const bilal = await person('bilal@test.com', 'male');
      const list = await clanDestinationService.list({ menteeId: bilal.id });
      const g = list.find((c) => c.id === girls.id);
      expect(g).toMatchObject({ suggested: false, blocked: "Girls' clan", audience: 'female' });
      expect(list.find((c) => c.id === leaderless.id)?.suggested).toBeFalsy();
    });

    it('ranks the girls\' clan up for a girl', async () => {
      const amna = await person('amna@test.com', 'female');
      const list = await clanDestinationService.list({ menteeId: amna.id });
      expect(list.find((c) => c.id === girls.id).fit).toMatchObject({ gender: 'match' });
      expect(list.findIndex((c) => c.id === girls.id)).toBeLessThan(list.findIndex((c) => c.id === mixed.id));
    });
  });
});
