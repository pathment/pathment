import type { ProctorSnapshot } from '@/lib/proctoring/types';

/**
 * Reading a proctor log for a reviewer: which events matter, how much, the
 * pictures taken around each, and one low / medium / high for the attempt.
 *
 * It is a reading order, not a verdict. The rule is short on purpose so it can
 * be shown next to the result.
 */
export type Risk = 'low' | 'medium' | 'high';
export interface LogEvent { type: string; at: string; meta?: Record<string, unknown> | null }

const HIGH = new Set([
  'left_assessment', 'auto_submitted_left_page', 'camera_off', 'camera_covered', 'virtual_camera',
  'screen_share_stopped', 'multiple_monitors', 'app_background',
]);
const MEDIUM = new Set([
  'focus_loss', 'window_blur', 'fullscreen_exit', 'not_fullscreen', 'screenshot_key', 'paste_blocked', 'drop_blocked',
  'camera_frozen', 'screen_share_wrong_surface', 'page_closed', 'camera_unavailable',
]);
/** Said by another event already, or good news. */
const QUIET = new Set([
  'connection_restored', 'fullscreen_restored', 'returned_to_assessment', 'camera_uncovered', 'camera_restored', 'camera_live',
  'screen_share_restored', 'app_foreground', 'page_closed',
]);

export const eventRisk = (type: string): Risk => (HIGH.has(type) ? 'high' : MEDIUM.has(type) ? 'medium' : 'low');

const ms = (at: string) => new Date(at).getTime();
const NEAR_MS = 90_000;

export interface TimelineRow extends LogEvent {
  risk: Risk;
  /** The same thing repeated within a minute, shown once. */
  times: number;
  /** How long they were away, when they came back. */
  awayMs?: number;
  /** The nearest camera and screen pictures, within a minute and a half. */
  photos: ProctorSnapshot[];
}

/** The log as rows, oldest first: repeats folded, one leave shown once, pictures matched. */
export function buildTimeline(events: LogEvent[], snapshots: ProctorSnapshot[]): TimelineRow[] {
  const seen = new Set<string>();
  const log = events
    .filter((e) => { const k = `${e.type}|${e.at}`; if (seen.has(k) || !Number.isFinite(ms(e.at))) return false; seen.add(k); return true; })
    .sort((a, b) => ms(a.at) - ms(b.at));
  const leaves = log.filter((e) => e.type === 'left_assessment').map((e) => ms(e.at));
  const near = (t: number, source: 'camera' | 'screen') => snapshots
    .filter((s) => (s.source === 'screen' ? 'screen' : 'camera') === source && Math.abs(ms(s.at) - t) <= NEAR_MS)
    .sort((a, b) => Math.abs(ms(a.at) - t) - Math.abs(ms(b.at) - t))[0];

  const rows: TimelineRow[] = [];
  let opened = false;
  for (const e of log) {
    const t = ms(e.at);
    if (e.type === 'returned_to_assessment') {
      const left = [...rows].reverse().find((r) => r.type === 'left_assessment');
      // A reopened page can report it twice, once from the server's guess: the longer one is right.
      if (left) left.awayMs = Math.max(left.awayMs ?? 0, Number(e.meta?.awayMs) || 0);
      continue;
    }
    if (QUIET.has(e.type)) continue;
    if (e.type === 'attempt_opened') { if (!opened) { opened = true; continue; } }
    // The tab and window events of a leave that is already a row.
    if ((e.type === 'focus_loss' || e.type === 'window_blur') && leaves.some((l) => Math.abs(l - t) < 3000)) continue;
    const last = rows[rows.length - 1];
    if (last && last.type === e.type && e.type !== 'left_assessment' && t - ms(last.at) < 60_000) { last.times += 1; continue; }
    rows.push({ ...e, risk: eventRisk(e.type), times: 1, photos: [near(t, 'camera'), near(t, 'screen')].filter(Boolean) as ProctorSnapshot[] });
  }
  return rows;
}

/** 2h 05m · 3m 10s · 12s */
export function fmtDuration(value: number): string {
  const s = Math.round(value / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Leaving, totalled: how often, how often they came back, and for how long. */
export function leaveTotals(rows: TimelineRow[]) {
  const left = rows.filter((r) => r.type === 'left_assessment');
  const away = left.filter((r) => r.awayMs !== undefined).map((r) => r.awayMs as number);
  return { left: left.length, back: away.length, awayMs: away.reduce((n, v) => n + v, 0), longestMs: Math.max(0, ...away) };
}

/** Away this long in total is serious on its own. */
const LONG_AWAY_MS = 2 * 60_000;

export const RISK_RULE = 'High: a virtual camera, two minutes or more away in total, or three or more serious events. Medium: any serious event, or three or more smaller ones. Low: everything else.';

/** One word for the attempt, by RISK_RULE. */
export function attemptRisk(rows: TimelineRow[]): Risk {
  const high = rows.filter((r) => r.risk === 'high').length;
  const medium = rows.filter((r) => r.risk === 'medium').reduce((n, r) => n + r.times, 0);
  if (rows.some((r) => r.type === 'auto_submitted_left_page' || r.type === 'virtual_camera') || leaveTotals(rows).awayMs >= LONG_AWAY_MS || high >= 3) return 'high';
  return high > 0 || medium >= 3 ? 'medium' : 'low';
}
