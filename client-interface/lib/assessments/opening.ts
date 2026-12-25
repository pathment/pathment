/**
 * Counting down to an assessment that opens at a set time. The server decides
 * when it is open; this only says how long is left, from the server's clock
 * carried forward by a timer that ignores changes to the device's own clock.
 */

export interface ServerClock {
  now: () => number;
  /**
   * The computer slept, or its clock was changed: the carried time can't be
   * trusted until the server is asked again.
   */
  drifted: () => boolean;
}

export function serverClock(
  serverNow: string | number | undefined,
  { wall = Date.now, steady = () => performance.now() }: { wall?: () => number; steady?: () => number } = {},
): ServerClock {
  const wall0 = wall();
  const steady0 = steady();
  const parsed = serverNow == null ? NaN : new Date(serverNow).getTime();
  const base = Number.isNaN(parsed) ? wall0 : parsed;
  return {
    now: () => base + (steady() - steady0),
    drifted: () => Math.abs((wall() - wall0) - (steady() - steady0)) > 3000,
  };
}

export interface CountdownParts { days: number; hours: number; minutes: number; seconds: number }

/** Rounded up, so it reads 0:00 only once the time has really come. */
export function countdownParts(ms: number): CountdownParts {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return { days: Math.floor(s / 86400), hours: Math.floor((s % 86400) / 3600), minutes: Math.floor((s % 3600) / 60), seconds: s % 60 };
}

const two = (n: number) => String(n).padStart(2, '0');

/** For the browser tab: "2d 03:04:05", "03:04:05", "04:05". */
export function countdownText({ days, hours, minutes, seconds }: CountdownParts): string {
  if (days) return `${days}d ${two(hours)}:${two(minutes)}:${two(seconds)}`;
  return hours ? `${two(hours)}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}
