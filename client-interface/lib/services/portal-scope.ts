import { roleFromPathname, type NotificationRole } from '@/lib/utils/notification-audience';
import { readClanChoice } from '@/lib/services/clan-choice';
import { poolIdOf } from '@/lib/utils/clan-selection';
import { getUser } from '@/lib/services/token-store';

/**
 * Which portal the user currently has open, sent with every request.
 *
 * A person can hold several roles at once — lead mentor of one clan, co-mentor
 * of another, learner in a third — and until now only the browser knew which
 * portal was open. The server answered every "my stuff" question with the union
 * of all of them, so the mentee Roadblocks page listed the user's MENTEES'
 * roadblocks and the mentee inbox listed the threads they hold as a mentor.
 *
 * The portal is read from the URL rather than from React state so that any
 * caller gets it — including the axios interceptors, which sit outside the
 * component tree. `/mentee/blockers` is unambiguous about which hat is on, and
 * it is the same rule the notification bell already uses to decide which
 * notifications belong to the current portal (`roleFromPathname`).
 *
 * These headers can only ever NARROW what comes back: the server re-derives the
 * user's real roles and a portal they do not hold resolves to nothing extra.
 */

const ALL_CLANS = 'all';

export const PORTAL_ROLE_HEADER = 'X-Portal-Role';
export const ACTIVE_CLAN_HEADER = 'X-Active-Clan';

function currentPortalRole(): NotificationRole | null {
  if (typeof window === 'undefined') return null;
  return roleFromPathname(window.location.pathname);
}

function currentClanId(): string | null {
  if (typeof window === 'undefined') return null;
  const role = currentPortalRole();

  /**
   * The clan picker exists in the mentor and mentee portals. An admin screen
   * has no active clan, so sending one there is not a narrower question — it is
   * the user's OTHER hat bleeding into this one.
   *
   * It did exactly that. This read the mentor picker's clan for any portal that
   * was not 'mentee', admin included, so an admin who also mentors a clan
   * loaded the certificate round and got a verification queue narrowed to their
   * own ten mentees — while the approval banner, which sends no clan, still
   * described all 28. One screen, two answers: a clan shown as fully signed off
   * that opened to no decisions at all.
   */
  if (role === 'admin') return null;

  // The choice is stored per account, so the header needs to know whose it is.
  // No signed-in user means no clan to narrow by — which is the right answer
  // for the public and auth routes that reach this before a session exists.
  const userId = getUser<{ id?: string }>()?.id ?? null;
  if (!userId) return null;

  const saved = readClanChoice(role === 'mentee' ? 'mentee' : 'mentor', userId);
  if (!saved || saved === ALL_CLANS) return null;

  /**
   * The learner's picker holds a clan OR a selection pool under one key, and a
   * pool is not a clan. Sent as one it is simply malformed: the server drops
   * anything that is not a uuid and then answers as though no clan had been
   * chosen — which, for a learner who is in more than one clan, is a 400 and a
   * dead page rather than an answer. A round's work is read through
   * `/api/candidate`, which is scoped by the pool membership and needs no clan.
   */
  if (poolIdOf(saved)) return null;
  return saved;
}

/**
 * A mentor screen hosted on an admin page asks as a mentor, of one clan.
 *
 * A selection round renders clan review as its Candidates tab. That screen's
 * endpoints answer for the portal and clan the request names, and from
 * `/admin/...` the pathname says "admin, no clan" — which asks the wrong
 * question. While the screen is mounted, `pinPortalScope` makes every request
 * say "mentor, this clan"; the returned function puts it back. The server
 * still authorises each call against the caller's real roles: this only ever
 * narrows what comes back.
 */
let pinned: { role: NotificationRole; clanId: string } | null = null;

export function pinPortalScope(role: NotificationRole, clanId: string): () => void {
  const mine = { role, clanId };
  pinned = mine;
  return () => { if (pinned === mine) pinned = null; };
}

/** Headers describing the current portal. Empty on the server or a neutral page. */
export function portalScopeHeaders(): Record<string, string> {
  if (pinned) return { [PORTAL_ROLE_HEADER]: pinned.role, [ACTIVE_CLAN_HEADER]: pinned.clanId };
  const headers: Record<string, string> = {};
  const role = currentPortalRole();
  if (role) headers[PORTAL_ROLE_HEADER] = role;
  const clanId = currentClanId();
  if (clanId) headers[ACTIVE_CLAN_HEADER] = clanId;
  return headers;
}
