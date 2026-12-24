'use client';

import { useState } from 'react';
import { AlertTriangle, Camera, Eye, Loader2, Monitor, RotateCcw, Trash2 } from 'lucide-react';
import { ImageLightbox } from '@/components/shared/ImageLightbox';
import type { ProctorSnapshot } from '@/lib/proctoring/types';
import { attemptRisk, buildTimeline, fmtDuration, leaveTotals, RISK_RULE, type LogEvent, type Risk, type TimelineRow } from '@/lib/proctoring/review';
import { DEVICE_MISSING_TEXT } from '@/lib/proctoring/devices';

export { fmtDuration };

/**
 * How a reviewer reads a proctored attempt, for any host: the interruptions
 * (came back after closing the page, offline, out of fullscreen) with how
 * long, the behaviour flags in words, and each snapshot marked webcam or screen.
 */

export const FLAG_LABEL: Record<string, string> = {
  focus_loss: 'Left the tab',
  window_blur: 'Window lost focus',
  fullscreen_exit: 'Exited fullscreen',
  not_fullscreen: 'Never went fullscreen',
  time_expired: 'Time ran out (auto-submitted)',
  paste_blocked: 'Paste blocked',
  copy_blocked: 'Copy blocked',
  context_menu_blocked: 'Right-click blocked',
  cut_blocked: 'Cut blocked',
  drop_blocked: 'Tried to drag text in',
  shortcut_blocked: 'Blocked keyboard shortcut (copy, print, dev tools…)',
  screenshot_key: 'Pressed a screenshot key',
  left_assessment: 'Left the assessment (another tab, window or app)',
  auto_submitted_left_page: 'Submitted automatically for leaving the page',
  camera_covered: 'Camera covered (black picture)',
  camera_frozen: 'Camera picture frozen',
  virtual_camera: 'Used a virtual camera, which can play a recording',
  attempt_opened: 'Opened the page again',
  camera_unavailable: 'Continued without a camera',
  mic_unavailable: 'Continued without a microphone',
  camera_off: 'Camera turned off',
  camera_restored: 'Camera restored',
  // From the phone app — same log, different vocabulary.
  app_background: 'Left the app',
  app_foreground: 'Came back to the app',
  camera_live: 'Camera on',
  snapshot_failed: 'A photo failed to send',
  screen_share_stopped: 'Stopped sharing the screen',
  screen_share_restored: 'Shared the screen again',
  screen_share_wrong_surface: 'Tried to share a tab/window, not the screen',
  multiple_monitors: 'More than one monitor connected',
  video_interrupted: 'Video recording cut off',
  video_too_large: 'Video too large to send',
  connection_lost: 'Went offline',
  fullscreen_unavailable: 'Browser couldn’t go fullscreen',
};

/** Events that only carry the timing for the interruptions line, not flags of their own. */
const TIMING_ONLY = new Set(['attempt_opened', 'connection_restored', 'fullscreen_restored', 'returned_to_assessment', 'camera_uncovered', 'page_closed']);

/** The server's totals (proctoring media.proctorStats). */
export interface ProctorStats {
  opens: number;
  resumes: number;
  awayMs: number;
  offline: number;
  offlineMs: number;
  fullscreenExits: number;
  fullscreenOutMs: number;
  fullscreenUnavailable: boolean;
}

/** "Came back 1× (away 3m 10s) · Offline 2× (1m 05s) · Out of fullscreen 1× (12s)" */
function Interruptions({ stats }: { stats: ProctorStats }) {
  const parts: string[] = [];
  if (stats.resumes) parts.push(`Came back after closing or losing the page ${stats.resumes}×${stats.awayMs ? ` (away ${fmtDuration(stats.awayMs)})` : ''}`);
  if (stats.offline) parts.push(`Offline ${stats.offline}×${stats.offlineMs ? ` (${fmtDuration(stats.offlineMs)})` : ''}`);
  if (stats.fullscreenExits) parts.push(`Out of fullscreen ${stats.fullscreenExits}×${stats.fullscreenOutMs ? ` (${fmtDuration(stats.fullscreenOutMs)})` : ''}`);
  if (!parts.length) return null;
  return (
    <p className="mb-2 inline-flex items-start gap-1.5 rounded-lg bg-slate-50 dark:bg-white/5 px-2.5 py-1.5 text-xs text-slate-600">
      <RotateCcw className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />{parts.join(' · ')}
    </p>
  );
}

/** A thumbnail's corner badge: was this the webcam or the shared screen? */
export function SourceBadge({ source }: { source?: 'camera' | 'screen' }) {
  const Icon = source === 'screen' ? Monitor : Camera;
  return (
    <span className="absolute bottom-0.5 left-0.5 inline-flex items-center rounded bg-black/60 p-0.5 text-white" title={source === 'screen' ? 'Screen' : 'Webcam'}>
      <Icon className="h-2.5 w-2.5" />
    </span>
  );
}

/**
 * A row of snapshot thumbnails, opening in the viewer the rest of the product
 * uses for an image.
 *
 * These used to be plain links to the Cloudinary URL, which threw the reviewer
 * out of the application into a raw image on another origin and gave them no
 * way back or forward. The lightbox keeps them on the page and steps through
 * the attempt, which is how a proctor log is actually read.
 */
export function SnapshotStrip({ snapshots, size = 'md' }: { snapshots: ProctorSnapshot[]; size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'w-16 h-11' : 'w-20 h-14';
  const [openAt, setOpenAt] = useState<number | null>(null);
  const label = (s: ProctorSnapshot) => `${s.source === 'screen' ? 'Screen' : 'Webcam'} · ${new Date(s.at).toLocaleTimeString()}`;
  const current = openAt === null ? null : snapshots[openAt];

  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1">
      {snapshots.map((s, i) => (
        <button key={`${s.url}-${i}`} type="button" onClick={() => setOpenAt(i)}
          title={`${label(s)} (open full size)`}
          className="relative shrink-0 overflow-hidden rounded-lg border border-slate-200 hover:ring-2 hover:ring-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={s.url} alt={label(s)} className={`${box} object-cover`} />
          <SourceBadge source={s.source} />
        </button>
      ))}

      {current && (
        <ImageLightbox
          open
          onOpenChange={(v) => { if (!v) setOpenAt(null); }}
          file={{ id: openAt as number, fileName: label(current), fileUrl: current.url, fileType: 'image/jpeg' }}
          positionLabel={`${(openAt as number) + 1} / ${snapshots.length}`}
          canPrev={(openAt as number) > 0}
          canNext={(openAt as number) < snapshots.length - 1}
          onPrev={() => setOpenAt((i) => Math.max(0, (i ?? 0) - 1))}
          onNext={() => setOpenAt((i) => Math.min(snapshots.length - 1, (i ?? 0) + 1))}
        />
      )}
    </div>
  );
}

const RISK_STYLE: Record<Risk, { badge: string; dot: string; label: string }> = {
  high: { badge: 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300', dot: 'bg-red-500', label: 'High risk' },
  medium: { badge: 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200', dot: 'bg-amber-400', label: 'Medium risk' },
  low: { badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300', dot: 'bg-slate-300', label: 'Low risk' },
};
const LEFT_HOW: Record<string, string> = {
  tab_hidden: 'switched tab or minimised', window_blur: 'went to another window or app', page_closed: 'closed or refreshed the page', another_page: 'opened another page of the site',
};
const ENDED_WHY: Record<string, string> = { left_again: 'second leave', away_too_long: 'away too long' };

/** Leaving in four numbers, and any device they had to do without. */
function LeaveFacts({ rows }: { rows: TimelineRow[] }) {
  const t = leaveTotals(rows);
  const without = (type: string) => rows.filter((r) => r.type === type).pop();
  const missing = [
    { row: without('camera_unavailable'), name: 'camera' },
    { row: without('mic_unavailable'), name: 'microphone' },
  ].filter((m) => m.row);
  return (
    <>
      {t.left > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ['Left the page', `${t.left}×`],
            ['Came back', `${t.back}×`],
            ['Total time away', fmtDuration(t.awayMs)],
            ['Longest time away', fmtDuration(t.longestMs)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-slate-200 px-3 py-2">
              <dt className="text-[11px] text-slate-500">{label}</dt>
              <dd className="mt-0.5 text-base font-semibold tabular-nums text-slate-900">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {missing.map(({ row, name }) => {
        const why = DEVICE_MISSING_TEXT[String(row!.meta?.problem)];
        return (
          <p key={name} className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />Continued without a {name}{why ? `: ${why}` : ''}.
          </p>
        );
      })}
    </>
  );
}

/** How risky the attempt looks, and what happened in order with the pictures taken at that moment. */
export function ProctorTimeline({ events, snapshots }: { events: LogEvent[]; snapshots: ProctorSnapshot[] }) {
  const [all, setAll] = useState(false);
  const rows = buildTimeline(events, snapshots);
  if (!events.length) return null;
  const risk = attemptRisk(rows);
  // Smaller things stay folded away until asked for.
  const main = rows.filter((r) => r.risk !== 'low').slice(0, 12);
  const shown = all ? rows : main;
  return (
    <div className="mb-3">
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${RISK_STYLE[risk].badge}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${RISK_STYLE[risk].dot}`} />{RISK_STYLE[risk].label}
      </span>
      <p className="mt-1.5 text-[11px] text-slate-400">{RISK_RULE} This only helps you decide what to look at first.</p>
      <LeaveFacts rows={rows} />
      {shown.length > 0 && (
        <ol className="mt-3 space-y-2.5">
          {shown.map((r, i) => {
            const why = r.type === 'left_assessment' ? LEFT_HOW[String(r.meta?.reason)]
              : r.type === 'auto_submitted_left_page' ? ENDED_WHY[String(r.meta?.reason)] : undefined;
            return (
              <li key={`${r.type}-${r.at}-${i}`} className="flex items-start gap-2.5">
                <span title={RISK_STYLE[r.risk].label} className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${RISK_STYLE[r.risk].dot}`} />
                <div className="min-w-0 flex-1 text-xs">
                  <p className="font-medium text-slate-700">{FLAG_LABEL[r.type] || r.type}{r.times > 1 ? ` · ${r.times}×` : ''}</p>
                  <p className="text-slate-400 tabular-nums">
                    {new Date(r.at).toLocaleTimeString()}{why ? ` · ${why}` : ''}{r.awayMs !== undefined ? ` · away ${fmtDuration(r.awayMs)}` : ''}
                  </p>
                </div>
                {r.photos.length > 0 && <div className="shrink-0"><SnapshotStrip snapshots={r.photos} size="sm" /></div>}
              </li>
            );
          })}
        </ol>
      )}
      {rows.length > main.length && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-xs font-medium text-brand-700 hover:underline">
          {all ? 'Show only the serious ones' : `Show everything (${rows.length})`}
        </button>
      )}
    </div>
  );
}

/** The whole-attempt proctoring card: flags, a missing-screen warning, every snapshot. */
export function ProctorSummary({ proctor, screenRequired, submitted, canDelete, deleting, onDelete }: {
  proctor: { snapshots: ProctorSnapshot[]; flags?: LogEvent[]; flagCounts: Record<string, number>; stats?: ProctorStats };
  screenRequired?: boolean;
  submitted?: boolean;
  canDelete?: boolean;
  deleting?: boolean;
  onDelete?: () => void;
}) {
  const screens = proctor.snapshots.filter((s) => s.source === 'screen').length;
  const cams = proctor.snapshots.length - screens;
  const flags = Object.entries(proctor.flagCounts).filter(([type]) => !TIMING_ONLY.has(type));
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
          <Eye className="w-4 h-4 text-slate-500" /> Proctoring
        </div>
        {canDelete && proctor.snapshots.length > 0 && (
          <button onClick={onDelete} disabled={deleting}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600 disabled:opacity-50">
            {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            Delete images
          </button>
        )}
      </div>
      <ProctorTimeline events={proctor.flags || []} snapshots={proctor.snapshots} />
      {proctor.stats && <Interruptions stats={proctor.stats} />}
      {flags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 mb-3">
          {flags.map(([type, count]) => (
            <span key={type} className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">
              <AlertTriangle className="w-3 h-3" />{FLAG_LABEL[type] || type} · {count}
            </span>
          ))}
        </div>
      ) : <p className="text-xs text-slate-400 mb-3">No flags raised.</p>}
      {screenRequired && submitted && screens === 0 && (
        <p className="mb-3 inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Screen sharing was required, but no screen snapshot came through.
        </p>
      )}
      {proctor.snapshots.length > 0 && (
        <>
          <p className="mb-1 text-[11px] text-slate-400">{cams} webcam · {screens} screen</p>
          <SnapshotStrip snapshots={proctor.snapshots} />
        </>
      )}
    </div>
  );
}
