const { Op } = require('sequelize');
const { models } = require('../db');
const { board, activityOf, CLAN_ATTRIBUTES } = require('./clanBoard');
const { rank } = require('./clanSuggest');
const { isProgrammeClan, isNonProgrammeClan, isStandingClan } = require('../config/clanKinds');

/**
 * Every clan a mentee could be sent to, in any programme, and how alive it is.
 *
 * One list for both sides of a clan change: the mentee choosing a preference
 * and the admin deciding. Both used to see only live cohort clans of open
 * programmes, and only in the mentee's own programme for a move. In a
 * workspace whose main programme has closed that left Qantara 1 and 2 — while
 * the real activity was in that programme's STANDING clans, several of them
 * holding reviews every week.
 *
 * What makes a clan "alive" is whether its mentors actually run the weekly
 * review, so that is measured, not inferred: weeks in the last four with at
 * least one Clan Review, and the date of the last one.
 */


/**
 * What approving into `dest` does, given where the mentee is now.
 *   move        same programme, live clan → they leave it, their work comes with them
 *   move_cross  live clan → another programme: their current enrolment and its
 *               tasks are REMOVED (reassignMentee), so it needs confirming
 *   placement   from a closed/standing clan: nothing is ended
 *   join        into a standing clan: added, their current clan is unchanged
 */
function effectOf(fromClan, dest) {
  // Added rather than moved: their current clan is left alone. True of a
  // standing clan and of a selection round, neither of which is a programme
  // placement.
  if (isNonProgrammeClan(dest)) return 'join';
  const live = fromClan && fromClan.kind === 'cohort' && !fromClan.frozenAt;
  if (!live) return 'placement';
  return dest.programId === fromClan.programId ? 'move' : 'move_cross';
}

/**
 * @param {object}   o
 * @param {object}   [o.fromClan]        the clan they would leave ({ id, kind, frozenAt, programId })
 * @param {string}   [o.preferredClanId] the mentee's stated preference
 * @param {string[]} [o.excludeClanIds]  clans they are already in
 * @param {string[]|null} [o.programIds] an admin's programme scope (null = all)
 * @param {object}   [o.mentee]          who is moving ({ gender }), for the fit
 * @param {string}   [o.menteeId]        ...or their id, to look the gender up
 */
async function list({ fromClan = null, preferredClanId = null, excludeClanIds = [], programIds = null, mentee = null, menteeId = null } = {}) {
  const who = mentee || (menteeId ? await models.User.findByPk(menteeId, { attributes: ['id', 'gender'] }) : null);
  const where = {
    status: { [Op.ne]: 'archived' },
    [Op.or]: [{ kind: 'standing' }, { kind: 'cohort', frozenAt: null }],
  };
  if (Array.isArray(programIds)) where.programId = { [Op.in]: programIds };
  if (excludeClanIds.length) where.id = { [Op.notIn]: excludeClanIds };

  const clans = (await models.Clan.findAll({
    where,
    attributes: CLAN_ATTRIBUTES,
    include: [
      { model: models.User, as: 'leadMentor', attributes: ['id', 'firstName', 'lastName', 'gender'], required: false },
      { model: models.Program, as: 'program', attributes: ['id', 'name', 'closedAt'], required: false },
    ],
  }))
    // A cohort clan of a closed programme is a record; its standing clan is
    // where that programme lives on.
    // A selection round is not somewhere you move a mentee TO: it is a trial
    // they are invited into. Without naming the kinds that may be a
    // destination, a pool clan passed the "programme still open" test and was
    // offered alongside real clans.
    .filter((c) => isStandingClan(c) || (isProgrammeClan(c) && !c.program?.closedAt));
  if (!clans.length) return [];

  /*
   * The shared clan card (clanBoard): load, seats, who it is for, levels, lead
   * and whether its mentors hold reviews — the same facts every placement
   * screen shows. A clan with no lead mentor is offered but never suggested.
   */
  const cards = new Map((await board(clans, {
    problemOf: (c, card) => (card.hasLead ? null : 'No lead mentor'),
  })).map((card) => [card.id, card]));

  /*
   * A closed clan lives on in the standing clan approved to continue it. When
   * someone asked for (or is leaving) a clan that has since closed, that
   * continuation is the obvious answer, so it is found and named.
   */
  const continuedFrom = new Map();
  const closedIds = [preferredClanId, fromClan?.id].filter(Boolean);
  if (closedIds.length && models.StandingClanRequest) {
    const links = await models.StandingClanRequest.findAll({
      where: { sourceClanId: { [Op.in]: closedIds }, status: 'approved', createdClanId: { [Op.ne]: null } },
      attributes: ['sourceClanId', 'createdClanId'],
      include: [{ model: models.Clan, as: 'sourceClan', attributes: ['name'], required: false }],
    }).catch(() => []);
    for (const l of links) continuedFrom.set(l.createdClanId, l.sourceClan?.name || 'their clan');
  }

  // How each clan fits this person by the shared rules: gender, capacity.
  // Level is not asked here — a mentee changing clans is past the intake.
  const fitOf = new Map(rank(
    { gender: who?.gender || null, fromClanId: fromClan?.id || null },
    [...cards.values()],
    { rules: { matchLevel: false } },
  ).map((x) => [x.clanId, x]));

  const shaped = clans.map((c) => {
    const card = cards.get(c.id);
    const ranked = fitOf.get(c.id);
    const effect = effectOf(fromClan, c);
    return {
      ...card,
      // Kept under their old names for the screens that read them.
      mentor: card.lead?.name || null,
      mentees: card.seated,
      programClosed: Boolean(c.program?.closedAt),
      sameProgram: Boolean(fromClan && c.programId === fromClan.programId),
      preferred: c.id === preferredClanId,
      // "Continues Algorithm Avengers Clan 2026": the standing clan a closed one became.
      continues: continuedFrom.get(c.id) || null,
      effect,
      fit: ranked?.fit || null,
      // Why the system will not suggest it (full, the other gender's clan,
      // inactive, no lead). Still choosable by hand.
      blocked: ranked?.blocked || null,
    };
  });

  /*
   * Suggested order: what they asked for, then their own programme, then the
   * clans whose mentors actually meet, then the lighter load. Inactive clans
   * and cross-programme moves sink — still offered, never recommended.
   */
  // Hard stops for a suggestion: no room, or the other gender's clan.
  const walled = (d) => d.full || d.fit?.gender === 'other';
  const score = (d) => (d.preferred ? 1e6 : 0)
    + (d.continues && !walled(d) ? 5e5 : 0)
    + (d.fit?.gender === 'match' ? 2e3 : 0)
    + (walled(d) || d.problem ? -2e3 : 0)
    + (d.sameProgram ? 1e4 : 0)
    + d.reviewWeeks * 100
    + (d.status === 'active' ? 50 : -500)
    + (d.effect === 'move_cross' ? -300 : 0)
    - d.active;
  shaped.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));

  let picks = 0;
  for (const d of shaped) {
    d.suggested = !d.preferred && !walled(d) && !d.problem
      && (Boolean(d.continues) || (picks < 3 && d.status === 'active' && d.activity !== 'none' && d.effect !== 'move_cross'));
    if (d.suggested) picks += 1;
  }
  return shaped;
}

module.exports = { list, effectOf, activityOf };
