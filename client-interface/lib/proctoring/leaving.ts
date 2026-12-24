/**
 * Leaving a fully proctored attempt, in one place.
 *
 * Leaving never ends the attempt. Each time they come back they are warned and
 * told how long they were away, and every leave and its length goes in the log
 * for the reviewer, who decides what it means. The count is kept on the device
 * so a refresh doesn't start it again; the server counts from its own log
 * (server/src/proctoring/rules.js countLeaves) for another device.
 */

/** The rule as a candidate reads it before starting. */
export const LEAVE_RULE_TEXT = 'If you leave the page you get a warning when you come back. How many times you leave, and how long you are away, is recorded for the reviewers.';

/** "left 1 time", "left 3 times": beside the Proctored label. */
export const leftTimes = (n: number) => `left ${n} time${n === 1 ? '' : 's'}`;

/** Kept on the device for one attempt, so a refresh doesn't start the count again. */
export interface LeaveMemory {
  count: number;
  /** Set while they are away. */
  leftAt?: number;
}
const key = (id: string) => `pathment.proctor.${id}.leaves`;
export const readLeaves = (id: string | null): LeaveMemory => {
  try { const v = id && localStorage.getItem(key(id)); const m = v ? (JSON.parse(v) as LeaveMemory) : null; return m && Number.isFinite(m.count) ? m : { count: 0 }; } catch { return { count: 0 }; }
};
export const writeLeaves = (id: string | null, m: LeaveMemory | null) => {
  if (!id) return;
  try { if (m) localStorage.setItem(key(id), JSON.stringify(m)); else localStorage.removeItem(key(id)); } catch { /* private mode: memory still has it */ }
};
