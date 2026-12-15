/**
 * clanBoard — every fact a "which clan?" screen shows about a clan, loaded once.
 *
 * Intake assignment, round placement, the handover pool and a clan change all
 * show the same card for a clan: who leads it, who it is for, which levels it
 * serves, how many mentees are attending and how many are paused, how many
 * seats are left, and whether its mentors actually hold the weekly review.
 * They used to load four different subsets of that, so the same clan looked
 * different on each screen. This loads it one way, in a fixed number of
 * queries however many clans there are, in the shape clanSuggest ranks.
 *
 * Each flow still decides two things itself:
 *   - WHICH clans (its own where clause or instances), and
 *   - `problemOf` — why one of them cannot take anybody in that flow (a round
 *     needs a lead mentor; the handover pool cannot place into a closed
 *     programme's cohort clan). A clan with a problem is still shown, with the
 *     problem beside it, and never suggested.
 */
const { Op } = require('sequelize');
const { models, sequelize } = require('../db');
const { isClanSuggestable } = require('../config/clanStatus');
const { audienceOf, normGender } = require('./clanSuggest');

const SEATED = ['active', 'paused'];
const REVIEW_WINDOW_DAYS = 28;

const CLAN_ATTRIBUTES = [
  'id', 'name', 'kind', 'status', 'programId', 'avatarUrl', 'frozenAt',
  'maxMentees', 'levels', 'countries', 'tags', 'leadMentorId',
];

const fullName = (u) => (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || null : null);

/** "regular" 3-4 of 4 weeks · "irregular" 1-2 · "none" — no review in four weeks. */
const activityOf = (weeks) => (weeks >= 3 ? 'regular' : weeks >= 1 ? 'irregular' : 'none');

/**
 * Weeks in the last four with at least one Clan Review, and the last one.
 * Raw because it is one grouped read; the id list it filters on was already
 * read through the scoped Clan model, which is the tenant boundary.
 */
async function reviewActivity(ids, { transaction } = {}) {
  if (!ids.length) return new Map();
  const rows = await sequelize.query(
    `SELECT clan_id,
            COUNT(DISTINCT date_trunc('week', session_date)) FILTER (WHERE session_date >= current_date - :days) AS weeks,
            MAX(session_date) AS last_review
       FROM cohort_review_sessions
      WHERE clan_id IN (:ids) AND kind = 'review'
      GROUP BY clan_id`,
    { replacements: { ids, days: REVIEW_WINDOW_DAYS }, type: sequelize.QueryTypes.SELECT, transaction },
  );
  return new Map(rows.map((r) => [r.clan_id, { weeks: Number(r.weeks || 0), lastReviewAt: r.last_review || null }]));
}

/**
 * The board for these clans (Clan instances or plain rows carrying
 * CLAN_ATTRIBUTES, optionally with `program` and `leadMentor` included).
 *
 * @param {object[]} clans
 * @param {object}   [o]
 * @param {(clan, facts) => string|null} [o.problemOf]  why this clan cannot take anyone here
 * @returns {Promise<object[]>} one card per clan, in the order given
 */
async function board(clans, { problemOf = () => null, transaction } = {}) {
  const list = (clans || []).filter(Boolean);
  if (!list.length) return [];
  const ids = list.map((c) => c.id);

  const [memberships, reviews, programs] = await Promise.all([
    models.ClanMembership.findAll({
      where: { clanId: { [Op.in]: ids }, status: { [Op.in]: SEATED }, role: { [Op.in]: ['mentee', 'lead_mentor', 'co_mentor'] } },
      attributes: ['clanId', 'role', 'status', 'userId'],
      include: [{ model: models.User, as: 'user', attributes: ['id', 'firstName', 'lastName', 'gender'] }],
      transaction,
    }),
    reviewActivity(ids, { transaction }).catch(() => new Map()),
    // Programme names, unless the caller already included them.
    (async () => {
      const missing = [...new Set(list.filter((c) => c.programId && !c.program).map((c) => c.programId))];
      if (!missing.length) return new Map();
      const rows = await models.Program.findAll({
        where: { id: { [Op.in]: missing } }, attributes: ['id', 'name', 'pictureUrl', 'status', 'closedAt'], transaction,
      });
      return new Map(rows.map((p) => [p.id, p]));
    })(),
  ]);

  const byClan = new Map(ids.map((id) => [id, []]));
  for (const m of memberships) byClan.get(m.clanId)?.push(m);

  return list.map((c) => {
    const mine = byClan.get(c.id) || [];
    const mentees = mine.filter((m) => m.role === 'mentee');
    const active = mentees.filter((m) => m.status === 'active').length;
    const paused = mentees.length - active;
    const genders = { female: 0, male: 0, unknown: 0 };
    for (const m of mentees) genders[normGender(m.user?.gender) || 'unknown'] += 1;

    // The lead is whoever holds the active lead seat; the clan's own column is
    // the fallback for clans whose roster predates it.
    const leadSeat = mine.find((m) => m.role === 'lead_mentor' && m.status === 'active');
    const leadUser = leadSeat?.user || c.leadMentor || null;
    const lead = leadUser ? { id: leadUser.id, name: fullName(leadUser), gender: normGender(leadUser.gender) } : null;

    const tags = Array.isArray(c.tags) ? c.tags : [];
    const { audience, source } = audienceOf({ tags, female: genders.female, male: genders.male, leadGender: lead?.gender });
    const cap = c.maxMentees || null;
    const seated = mentees.length;
    const review = reviews.get(c.id) || { weeks: 0, lastReviewAt: null };
    const program = c.program || programs.get(c.programId) || null;

    const card = {
      id: c.id,
      name: c.name,
      kind: c.kind || 'cohort',
      status: c.status || 'active',
      // Works, but the system never proposes it (config/clanStatus).
      inactive: !isClanSuggestable(c.status),
      frozen: Boolean(c.frozenAt),
      avatarUrl: c.avatarUrl || null,
      programId: c.programId || null,
      programName: program?.name || null,
      programPictureUrl: program?.pictureUrl || null,
      programClosed: Boolean(program?.closedAt) || ['completed', 'archived'].includes(program?.status),
      lead,
      hasLead: Boolean(lead),
      coMentorCount: mine.filter((m) => m.role === 'co_mentor' && m.status === 'active').length,
      levels: Array.isArray(c.levels) ? c.levels : [],
      countries: Array.isArray(c.countries) ? c.countries : [],
      tags,
      audience,
      audienceSource: source,
      genders,
      active,
      paused,
      seated,
      cap,
      room: cap ? Math.max(0, cap - seated) : null,
      full: Boolean(cap) && seated >= cap,
      reviewWeeks: review.weeks,
      lastReviewAt: review.lastReviewAt,
      activity: activityOf(review.weeks),
    };
    card.problem = problemOf(c, card) || null;
    return card;
  });
}

/** Load the clans matching `where` and build their board, ordered by name. */
async function loadBoard(where, { problemOf, transaction } = {}) {
  const clans = await models.Clan.findAll({
    where,
    attributes: CLAN_ATTRIBUTES,
    include: [
      { model: models.Program, as: 'program', attributes: ['id', 'name', 'pictureUrl', 'status', 'closedAt'], required: false },
      { model: models.User, as: 'leadMentor', attributes: ['id', 'firstName', 'lastName', 'gender'], required: false },
    ],
    order: [['name', 'ASC']],
    transaction,
  });
  return board(clans, { problemOf, transaction });
}

module.exports = { board, loadBoard, reviewActivity, activityOf, CLAN_ATTRIBUTES };
