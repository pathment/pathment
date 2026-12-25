'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Camera, Check, Code2, LogOut } from 'lucide-react';
import { useExamLockdown } from '@/lib/proctoring/useExamLockdown';
import { useSecondScreen } from '@/lib/proctoring/checks';
import { fmtDuration } from '@/lib/proctoring/review';
import type { ProctorState } from '@/lib/proctoring/useProctor';
import type { ScreenShare } from '@/lib/proctoring/useScreenShare';
import {
  BlockOverlay, CameraCoveredOverlay, CameraOffOverlay, FullscreenRequiredOverlay, OverlayButton, ScreenOffOverlay, SecondScreenOverlay,
} from './ProctorUI';

/** Faint, repeated name across the page, so a photo or screenshot of it says whose it was. */
export function Watermark({ text }: { text: string }) {
  const safe = text.slice(0, 80).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const width = Math.max(260, safe.length * 8 + 60);
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='170'><text x='50%' y='50%' text-anchor='middle' transform='rotate(-22 ${width / 2} 85)' font-family='sans-serif' font-size='14' fill='#64748b' fill-opacity='0.13'>${safe}</text></svg>`;
  return <div aria-hidden data-watermark className="pointer-events-none fixed inset-0 z-[43]" style={{ backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")` }} />;
}

/** The warning they meet every time they come back. */
function LeftOverlay({ noun, times, awayMs, onAcknowledge }: { noun: string; times: number; awayMs: number | null; onAcknowledge: () => void }) {
  return (
    <BlockOverlay
      icon={<LogOut className="h-8 w-8" />}
      title={`Warning: you left the ${noun}`}
      action={<OverlayButton onClick={onAcknowledge} icon={<Check className="h-5 w-5" />}>I understand, continue</OverlayButton>}
    >
      {awayMs !== null && <>You were away for <span className="font-semibold text-slate-900">{fmtDuration(Math.max(1000, awayMs))}</span>. </>}
      You have left <span className="font-semibold text-slate-900">{times} time{times === 1 ? '' : 's'}</span> so far. Each time, and how long you were away, is recorded for the reviewers. Please stay on this page until you submit.
    </BlockOverlay>
  );
}

/**
 * Everything that keeps a proctored attempt honest, for any host: the lockdown
 * and leave warning, the second-screen watch, the watermark, and every cover
 * the candidate can meet, one at a time. A host calls this once and renders
 * `overlays` inside the attempt.
 *
 * `proctored` is full proctoring (camera and entire screen). Without it only
 * the camera cover applies, for an attempt that just records video answers.
 */
export function useExamGuard({
  noun, active, proctored, cameraRequired, proctor, screen, attemptId, initialLeaves, pause = false, preview = false, watermark, onRecoverCamera, onWithoutCamera,
}: {
  noun: string;
  /** The questions are on screen. */
  active: boolean;
  proctored: boolean;
  cameraRequired: boolean;
  proctor: ProctorState;
  screen: ScreenShare;
  attemptId: string | null;
  /** Leaves the server already counted. */
  initialLeaves?: number;
  /** A permission prompt the host opened is up: losing focus is expected. */
  pause?: boolean;
  /** Show it as a preview: menus and keys are refused, nothing is watched. */
  preview?: boolean;
  /** Who is taking it, written faintly across the page. */
  watermark?: string | null;
  onRecoverCamera: () => Promise<void> | void;
  /** A camera that breaks part way need not stop them: carry on without it. Left out, the camera is required. */
  onWithoutCamera?: () => void;
}): { leaves: number; clear: () => void; overlays: ReactNode; covered: boolean } {
  const watch = active && proctored && !preview;
  const secondScreen = useSecondScreen();
  // The browser may ask for the camera again: that prompt taking focus isn't leaving.
  const [recovering, setRecovering] = useState(false);
  const recover = async () => { setRecovering(true); try { await onRecoverCamera(); } finally { setRecovering(false); } };
  const lock = useExamLockdown({
    active: active && proctored,
    watchLeaving: !preview,
    log: proctor.log,
    storageKey: preview ? null : attemptId,
    initialLeaves,
    pauseAwayWatch: pause || recovering || screen.busy,
  });

  const { log } = proctor;
  useEffect(() => {
    if (watch && secondScreen === true) log('multiple_monitors', { during: 'attempt' });
  }, [watch, secondScreen, log]);

  let cover: ReactNode = null;
  if (active && !preview) {
    if (cameraRequired && !proctor.cameraLive) cover = <CameraOffOverlay noun={noun} onRetry={recover} onWithout={onWithoutCamera} />;
    else if (proctored && !screen.live) {
      cover = <ScreenOffOverlay noun={noun} screen={screen} onShared={() => { proctor.log('screen_share_restored'); void proctor.requestFullscreen(); }} />;
    } else if (proctored && proctor.cameraCovered) cover = <CameraCoveredOverlay noun={noun} onWithout={onWithoutCamera} />;
    else if (proctored && secondScreen === true) cover = <SecondScreenOverlay noun={noun} />;
    else if (proctor.fullscreenBlocked) cover = <FullscreenRequiredOverlay noun={noun} onEnter={proctor.requestFullscreen} onCannot={proctor.continueWithoutFullscreen} />;
    else if (lock.awayOpen) cover = <LeftOverlay noun={noun} times={lock.awayCount} awayMs={lock.lastAwayMs} onAcknowledge={lock.acknowledge} />;
  }
  if (!cover && lock.panelOpen) {
    cover = (
      <BlockOverlay icon={<Code2 className="h-8 w-8" />} title="Close the panel beside the page" clockRunning={!preview}>
        The developer tools or a side panel are open next to this {noun}, so your questions are hidden. Close it and this goes away by itself.
      </BlockOverlay>
    );
  }
  if (!cover && lock.inspectOpen) {
    cover = (
      <BlockOverlay tone="amber" icon={<Code2 className="h-8 w-8" />} title="Looking at the page’s code is not allowed" clockRunning={!preview}
        action={<OverlayButton onClick={lock.acknowledge} icon={<Check className="h-5 w-5" />}>I understand, continue</OverlayButton>}>
        The developer tools stay closed during this {noun}.{preview ? '' : ' This was recorded for the reviewers.'}
      </BlockOverlay>
    );
  }
  if (!cover && lock.screenshotOpen) {
    cover = (
      <BlockOverlay tone="amber" icon={<Camera className="h-8 w-8" />} title="Screenshots are not allowed" clockRunning={!preview}
        action={<OverlayButton onClick={lock.acknowledge} icon={<Check className="h-5 w-5" />}>I understand, continue</OverlayButton>}>
        Taking pictures of this {noun}, or recording it, is not allowed.{preview ? '' : ' This was recorded for the reviewers.'}
      </BlockOverlay>
    );
  }

  return {
    leaves: lock.awayCount,
    clear: lock.clear,
    // Whoever is stopped should find no question behind the cover: hosts take it off the page.
    covered: !!cover,
    overlays: (
      <>
        {active && proctored && watermark && <Watermark text={watermark} />}
        {/* Always here, shown by one attribute, so a key press blanks the page at once. */}
        {active && proctored && <div aria-hidden className="exam-veil" />}
        {/* Solid, not blurred: this is what a snipping tool would capture. */}
        {lock.masked && <div aria-hidden className="fixed inset-0 z-[49] bg-slate-900" />}
        {cover}
      </>
    ),
  };
}
