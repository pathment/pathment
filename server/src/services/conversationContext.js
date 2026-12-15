'use strict';

/**
 * Where a direct message comes from: the clan (and its programme) a
 * conversation's counterpart belongs to, as the viewer is allowed to see it.
 *
 * A conversation stores no clan. It is worked out from memberships on every
 * read, because what matters is where the person is NOW: a mentee whose cohort
 * finished and who carries on in a standing clan should read as the standing
 * clan, and a stored value would have frozen with the cohort.
 *
 * This file is the rule only, with no database access, so it can be tested on
 * its own. `messagingService` runs the one membership query and hands the rows
 * here.
 *
 * ## The rule
 * Of the counterpart's active or paused memberships IN CLANS THE VIEWER MAY SEE,
 * the "context clan" is the first by:
 *   1. a clan the viewer is in too (the clan the conversation is about);
 *   2. a mentoring seat (lead, co-mentor, core team) before a learner seat, so a
 *      mentor who also learns elsewhere reads as the mentor they are here;
 *   3. active before paused;
 *   4. live clans (standing, running cohort) before finished ones, before a
 *      selection round, before the Open pool;
 *   5. the most recently joined.
 * Every other visible membership is returned in `others`, in the same order.
 *
 * A clan the viewer may not see is left out entirely: a mentee never learns
 * which other clans a classmate is in, and a programme-scoped admin never sees
 * a clan from a programme outside their scope.
 */

const MENTOR_ROLES = new Set(['lead_mentor', 'co_mentor', 'core_team']);

/** The Open pool is a pool-kind clan known by its name: nothing else marks it. */
const isOpenPoolClan = (clan) =>
  clan?.kind === 'pool' && String(clan.name || '').trim().toLowerCase() === 'open pool';

/** Has this clan stopped running (frozen cohort, or an inactive/archived clan)? */
const isFinishedClan = (clan) =>
  Boolean(clan?.frozenAt) || (clan?.status && clan.status !== 'active');

/** 0 live, 1 finished, 2 selection round, 3 Open pool. */
const clanRank = (clan) => {
  if (clan?.kind === 'pool') return isOpenPoolClan(clan) ? 3 : 2;
  return isFinishedClan(clan) ? 1 : 0;
};

/** The shape a client receives for one membership. */
const toClanRef = (membership) => {
  const clan = membership.clan || {};
  const kind = clan.kind || 'cohort';
  return {
    id: clan.id,
    name: clan.name || 'Unnamed clan',
    kind,
    isOpenPool: isOpenPoolClan(clan),
    finished: kind !== 'pool' && isFinishedClan(clan),
    paused: membership.status === 'paused',
    role: membership.role,
    programId: clan.programId || null,
    programName: clan.program?.name || null,
    programPictureUrl: clan.program?.pictureUrl || null,
  };
};

/**
 * Order one person's visible memberships, best context first.
 *
 * @param {Array} memberships  rows of { clanId, role, status, joinedAt, clan }
 * @param {Set<string>} viewerClanIds  clans the viewer is a member of
 */
const rankMemberships = (memberships, viewerClanIds = new Set()) =>
  [...memberships].sort((a, b) => {
    const shared = Number(viewerClanIds.has(b.clanId)) - Number(viewerClanIds.has(a.clanId));
    if (shared) return shared;
    const mentoring = Number(MENTOR_ROLES.has(b.role)) - Number(MENTOR_ROLES.has(a.role));
    if (mentoring) return mentoring;
    const paused = Number(a.status === 'paused') - Number(b.status === 'paused');
    if (paused) return paused;
    const rank = clanRank(a.clan) - clanRank(b.clan);
    if (rank) return rank;
    const aJoined = a.joinedAt ? new Date(a.joinedAt).getTime() : 0;
    const bJoined = b.joinedAt ? new Date(b.joinedAt).getTime() : 0;
    return bJoined - aJoined;
  });

/**
 * Build the context for every counterpart in one pass.
 *
 * @param {object} input
 * @param {string} input.viewerId
 * @param {string[]} input.counterpartIds
 * @param {Array} input.memberships  every active/paused membership of the viewer
 *   and the counterparts, each with its `clan` (and `clan.program`) loaded.
 * @param {{ unrestricted: boolean, clanIds: string[]|null }|null} input.scope
 *   the viewer's programme scope from `authzService.programScopeFor`.
 * @param {boolean} input.viewerIsAdmin  is the viewer looking as an admin? Only
 *   an admin is told that somebody has no clan: to anyone else an empty answer
 *   means "nothing you may see", which is not the same thing.
 * @returns {Map<string, object>} counterpartId -> context
 */
function buildConversationContexts({ viewerId, counterpartIds, memberships, scope, viewerIsAdmin }) {
  const unrestricted = Boolean(scope?.unrestricted);
  const visibleClanIds = new Set(unrestricted ? [] : (scope?.clanIds || []));
  const canSee = (clanId) => unrestricted || visibleClanIds.has(clanId);

  const viewerClanIds = new Set();
  const byUser = new Map();
  for (const membership of memberships || []) {
    if (!membership?.clan) continue;
    if (membership.userId === viewerId) viewerClanIds.add(membership.clanId);
    if (!byUser.has(membership.userId)) byUser.set(membership.userId, []);
    byUser.get(membership.userId).push(membership);
  }

  const contexts = new Map();
  for (const counterpartId of counterpartIds || []) {
    if (!counterpartId || counterpartId === viewerId) continue;
    const visible = (byUser.get(counterpartId) || []).filter((m) => canSee(m.clanId));
    const ranked = rankMemberships(visible, viewerClanIds);

    if (ranked.length) {
      const [primary, ...others] = ranked.map(toClanRef);
      contexts.set(counterpartId, { state: 'clan', clan: primary, others });
    } else if (viewerIsAdmin) {
      // An unrestricted admin sees every clan, so an empty answer really is
      // "no clan". A programme-scoped admin only knows there is none in THEIR
      // programmes, and saying exactly that leaks nothing about the others.
      contexts.set(counterpartId, {
        state: 'none',
        scope: unrestricted ? 'workspace' : 'programs',
        clan: null,
        others: [],
      });
    } else {
      contexts.set(counterpartId, { state: 'hidden', clan: null, others: [] });
    }
  }
  return contexts;
}

module.exports = {
  MENTOR_ROLES,
  isOpenPoolClan,
  isFinishedClan,
  clanRank,
  rankMemberships,
  buildConversationContexts,
};
