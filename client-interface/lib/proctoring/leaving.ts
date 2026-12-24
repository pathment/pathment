/**
 * The rule for leaving a fully proctored attempt, in one place.
 *
 * One warning, and the second leave submits it. Staying away too long submits
 * it the first time: they have seen the questions and had time to look them up.
 * Reopening a closed or refreshed page gets longer, because the camera and the
 * screen have to be set up again before the questions show.
 *
 * The server holds the same numbers (server/src/proctoring/rules.js LEAVING)
 * and decides again from its own log when an intake attempt is reopened.
 */
export const LEAVE_LIMIT = 2;
export const LONG_AWAY_MS = 30_000;
export const REOPEN_MS = 120_000;

export type LeaveEnd = 'left_again' | 'away_too_long';

/** Does this many leaves, or this long away, end the attempt? */
export function leaveEnds(leaves: number, awayMs = 0, closed = false): LeaveEnd | null {
  if (awayMs >= (closed ? REOPEN_MS : LONG_AWAY_MS)) return 'away_too_long';
  return leaves >= LEAVE_LIMIT ? 'left_again' : null;
}

export const LEAVE_END_TEXT: Record<LeaveEnd, string> = {
  left_again: 'you left the page again after a warning',
  away_too_long: 'you were away from the page for too long',
};

/** The rule as a candidate reads it before starting. */
export const LEAVE_RULE_TEXT = `If you leave the page you get one warning. If you leave a second time, or stay away for more than ${LONG_AWAY_MS / 1000} seconds, it is submitted automatically.`;

/** Kept on the device for one attempt, so a refresh doesn't start the count again. */
export interface LeaveMemory {
  count: number;
  /** Set while they are away. */
  leftAt?: number;
  /** The page was closed or reloaded, rather than left open behind something else. */
  closed?: boolean;
}
const key = (id: string) => `pathment.proctor.${id}.leaves`;
export const readLeaves = (id: string | null): LeaveMemory => {
  try { const v = id && localStorage.getItem(key(id)); const m = v ? (JSON.parse(v) as LeaveMemory) : null; return m && Number.isFinite(m.count) ? m : { count: 0 }; } catch { return { count: 0 }; }
};
export const writeLeaves = (id: string | null, m: LeaveMemory | null) => {
  if (!id) return;
  try { if (m) localStorage.setItem(key(id), JSON.stringify(m)); else localStorage.removeItem(key(id)); } catch { /* private mode: memory still has it */ }
};
