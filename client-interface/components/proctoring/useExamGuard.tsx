'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Camera, Check, LogOut, Loader2 } from 'lucide-react';
import { useExamLockdown } from '@/lib/proctoring/useExamLockdown';
import { useSecondScreen } from '@/lib/proctoring/checks';
import { LEAVE_END_TEXT, LEAVE_LIMIT, LONG_AWAY_MS, type LeaveEnd } from '@/lib/proctoring/leaving';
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

/** The one warning. */
function LeftOverlay({ noun, onAcknowledge }: { noun: string; onAcknowledge: () => void }) {
  return (
    <BlockOverlay
      icon={<LogOut className="h-8 w-8" />}
      title="This is your only warning"
      action={<OverlayButton onClick={onAcknowledge} icon={<Check className="h-5 w-5" />}>I understand, continue</OverlayButton>}
    >
      You left the {noun}, and it was recorded. <span className="font-semibold text-red-700 dark:text-red-300">If you leave again, it will be submitted automatically</span> with the answers you have so far. Staying away for more than {LONG_AWAY_MS / 1000} seconds also submits it.
    </BlockOverlay>
  );
}

/**
 * Everything that keeps a proctored attempt honest, for any host: the lockdown
 * and leave rule, the second-screen watch, the watermark, and every cover the
 * candidate can meet, one at a time. A host calls this once and renders
 * `overlays` inside the attempt; it only has to say how to submit (`onEnd`).
 *
 * `proctored` is full proctoring (camera and entire screen). Without it only
 * the camera cover applies, for an attempt that just records video answers.
 */
export function useExamGuard({
  noun, active, proctored, cameraRequired, proctor, screen, attemptId, initialLeaves, initialEnd, pause = false, preview = false, watermark, onRecoverCamera, onEnd,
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
  /** The server already decided leaving ended it. */
  initialEnd?: LeaveEnd | null;
  /** A permission prompt the host opened is up: losing focus is expected. */
  pause?: boolean;
  /** Show it as a preview: menus and keys are refused, nothing is watched. */
  preview?: boolean;
  /** Who is taking it, written faintly across the page. */
  watermark?: string | null;
  onRecoverCamera: () => Promise<void> | void;
  /** Leaving ended it. Submit what they have, finished or not. */
  onEnd: (reason: LeaveEnd) => void;
}): { leaves: number; ended: LeaveEnd | null; clear: () => void; overlays: ReactNode } {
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
    initialEnd,
    pauseAwayWatch: pause || recovering || screen.busy,
    onEnd,
  });

  const { log } = proctor;
  useEffect(() => {
    if (watch && secondScreen === true) log('multiple_monitors', { during: 'attempt' });
  }, [watch, secondScreen, log]);

  let cover: ReactNode = null;
  if (lock.ended) {
    cover = (
      <BlockOverlay icon={<Loader2 className="h-8 w-8 animate-spin" />} title={`Submitting your ${noun}`} clockRunning={false}
        footnote={<p className="mt-4 text-xs text-slate-500">Keep this page open until it has been sent.</p>}>
        It is being submitted automatically because {LEAVE_END_TEXT[lock.ended]}. The answers you gave so far are included.
      </BlockOverlay>
    );
  } else if (active && !preview) {
    if (cameraRequired && !proctor.cameraLive) cover = <CameraOffOverlay noun={noun} onRetry={() => void recover()} />;
    else if (proctored && !screen.live) {
      cover = <ScreenOffOverlay noun={noun} screen={screen} onShared={() => { proctor.log('screen_share_restored'); void proctor.requestFullscreen(); }} />;
    } else if (proctored && proctor.cameraCovered) cover = <CameraCoveredOverlay noun={noun} />;
    else if (proctored && secondScreen === true) cover = <SecondScreenOverlay noun={noun} />;
    else if (proctor.fullscreenBlocked) cover = <FullscreenRequiredOverlay noun={noun} onEnter={proctor.requestFullscreen} onCannot={proctor.continueWithoutFullscreen} />;
    else if (lock.awayOpen) cover = <LeftOverlay noun={noun} onAcknowledge={lock.acknowledge} />;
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
    ended: lock.ended,
    clear: lock.clear,
    overlays: (
      <>
        {active && proctored && watermark && <Watermark text={watermark} />}
        {/* Solid, not blurred: this is what a snipping tool would capture. */}
        {lock.masked && <div aria-hidden className="fixed inset-0 z-[49] bg-slate-900" />}
        {cover}
      </>
    ),
  };
}

export { LEAVE_LIMIT };
