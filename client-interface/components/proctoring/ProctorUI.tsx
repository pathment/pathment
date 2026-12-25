'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Laptop, Loader2, Maximize2, Monitor, MonitorOff, MonitorX, RotateCcw, ShieldCheck, VideoOff, WifiOff } from 'lucide-react';
import type { ScreenShare, ScreenShareProblem } from '@/lib/proctoring/useScreenShare';

/**
 * The proctoring screens a candidate meets, for any host (interviews, quizzes,
 * intake assessments, …): sharing the screen in setup; being stopped when the
 * camera or the share drops, or when they leave a required fullscreen; going
 * offline; a device that can't take part; and a video that didn't send.
 *
 * `tone` follows the page: the interview studio is dark, quizzes are light.
 * The blocking overlays are a light card on a blurred, darkened page, so the
 * questions behind them can't be read.
 */

export type Tone = 'dark' | 'light';
/** What the host calls the attempt — used in sentences ("This quiz is proctored…"). */
export type Noun = string;

const T = {
  dark: {
    card: 'border-slate-700 bg-slate-900/50',
    ok: 'border-emerald-500/40 bg-emerald-500/5',
    title: 'text-slate-100',
    body: 'text-slate-400',
    warn: 'text-amber-300',
    notice: 'border-amber-500/40 bg-amber-500/10 text-amber-100',
    noticeIcon: 'text-amber-300',
  },
  light: {
    card: 'border-slate-200 bg-white',
    ok: 'border-emerald-200 bg-emerald-50/60',
    title: 'text-slate-900',
    body: 'text-slate-500',
    warn: 'text-amber-700',
    notice: 'border-amber-200 bg-amber-50 text-amber-900',
    noticeIcon: 'text-amber-500',
  },
};

/** Why the screen share didn't take, in words a candidate can act on. */
export function ScreenProblem({ problem, tone = 'dark' }: { problem: ScreenShareProblem; tone?: Tone }) {
  return (
    <p className={`mt-2 text-xs text-left ${tone === 'dark' ? 'text-amber-300' : T[tone].warn}`}>
      {problem === 'not_entire_screen'
        ? 'You shared a tab or a window. Share your entire screen instead: pick “Entire screen” in the window that opens.'
        : problem === 'unsupported'
          ? 'This browser can’t share a screen. Use Chrome or Edge on a computer.'
          : 'Screen sharing was cancelled or blocked. It’s required here. Press the button and choose “Entire screen”. If nothing opens, allow screen sharing for this site in your browser or system settings.'}
    </p>
  );
}

/** The setup step: share the entire screen, with its state and any problem. */
export function ScreenShareStep({ screen, tone = 'dark' }: { screen: ScreenShare; tone?: Tone }) {
  const t = T[tone];
  return (
    <div className={`rounded-xl border p-3 ${screen.live ? t.ok : t.card}`}>
      <div className="flex items-center gap-3">
        <Monitor className={`w-5 h-5 shrink-0 ${screen.live ? 'text-emerald-500' : 'text-brand-500'}`} />
        <div className="min-w-0 flex-1">
          <p className={`text-sm font-medium ${t.title}`}>{screen.live ? 'Sharing your entire screen' : 'Share your entire screen'}</p>
          <p className={`text-xs ${t.body}`}>
            {screen.live
              ? 'Keep it shared until you finish. Stopping it pauses you, and the clock keeps running.'
              : 'In the window that opens, choose “Entire screen”. A tab or a single window won’t do.'}
          </p>
        </div>
        {screen.live
          ? <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-500" />
          : (
            <button type="button" onClick={() => void screen.start()} disabled={screen.busy}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
              {screen.busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Monitor className="w-3.5 h-3.5" />}Share screen
            </button>
          )}
      </div>
      {!screen.live && screen.problem && <ScreenProblem problem={screen.problem} tone={tone} />}
    </div>
  );
}

/** "This needs a computer": the device can't share a screen or record video. */
export function DeviceProblemNotice({ problem, noun, tone = 'dark' }: { problem: 'screen' | 'browser' | 'video'; noun: Noun; tone?: Tone }) {
  const t = T[tone];
  return (
    <div className={`rounded-xl border p-4 text-left text-sm flex items-start gap-2 ${t.notice}`}>
      <Laptop className={`w-4 h-4 shrink-0 mt-0.5 ${t.noticeIcon}`} />
      <span>
        {problem === 'screen'
          ? `This ${noun} is proctored with screen sharing, which this device can’t do.`
          : problem === 'browser'
            ? `This ${noun} is proctored, and this browser can’t check that only one screen is connected.`
          : `This ${noun} has questions you answer on video, which this browser can’t record.`}
        {' '}Open it on a laptop or desktop in {problem === 'video' ? 'Chrome, Edge or Firefox' : 'Chrome or Edge'} to take it.
      </span>
    </div>
  );
}

/**
 * A full-screen stop: nothing continues until the problem is fixed.
 *
 * A clear card on a heavily blurred backdrop, so the questions behind it
 * can't be read. A coloured strip says how serious it is, one big button
 * fixes it, and the strip at the bottom says the clock keeps running and
 * that the stop is recorded.
 */
export function BlockOverlay({ icon, title, children, action, footnote, tone = 'red', clockRunning = true }: {
  icon: ReactNode; title: string; children: ReactNode; action?: ReactNode; footnote?: ReactNode; tone?: 'red' | 'amber';
  /** Say the clock keeps running (off for a dialog the candidate opened themselves). */
  clockRunning?: boolean;
}) {
  const t = tone === 'red'
    ? { strip: 'bg-red-500', badge: 'bg-red-50 text-red-600 ring-red-100 dark:bg-red-500/15 dark:text-red-300 dark:ring-red-500/30' }
    : { strip: 'bg-amber-400', badge: 'bg-amber-50 text-amber-600 ring-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30' };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xl" role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-card shadow-2xl ring-1 ring-black/5">
        <div className={`h-1.5 ${t.strip}`} />
        <div className="px-7 pb-7 pt-8 text-center sm:px-9">
          <div className={`mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl ring-8 ${t.badge}`}>{icon}</div>
          <h2 className="text-2xl font-semibold text-slate-900">{title}</h2>
          <div className="mt-3 text-[15px] leading-relaxed text-slate-600">{children}</div>
          {action && <div className="mt-7">{action}</div>}
          {footnote}
        </div>
        {clockRunning && (
          <div className="flex items-center justify-center gap-4 border-t border-slate-100 bg-slate-50 px-6 py-3 text-xs text-slate-500 dark:bg-white/5">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300"><Clock className="h-3.5 w-3.5" />The clock is still running</span>
            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5" />Recorded for the reviewers</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** The one big button an overlay offers. */
export function OverlayButton({ onClick, disabled, busy, icon, children }: {
  onClick: () => void; disabled?: boolean; busy?: boolean; icon: ReactNode; children: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy}
      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50">
      {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : icon}{children}
    </button>
  );
}

const hint = 'mt-4 text-xs leading-relaxed text-slate-500';

/** The other way on, under the main button: a button too, so nobody misses it. */
function GoOnWithout({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick}
      className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-slate-300 bg-card px-4 py-2 text-sm font-medium text-slate-800 hover:border-brand-400 hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {children}
    </button>
  );
}

/** The way on for somebody whose camera has really broken. */
function WithoutCamera({ onClick }: { onClick: () => void }) {
  return (
    <>
      <GoOnWithout onClick={onClick}>Continue without a camera</GoOnWithout>
      <p className={hint}>If your camera has stopped working you can carry on. The reviewers will see that you did.</p>
    </>
  );
}

/** The camera went off: stop here until it's back, or (where the host allows) until a retry has failed. */
export function CameraOffOverlay({ noun, onRetry, onWithout }: { noun: Noun; onRetry: () => Promise<void> | void; onWithout?: () => void }) {
  const [tried, setTried] = useState(false);
  return (
    <BlockOverlay
      icon={<VideoOff className="h-8 w-8" />}
      title="Your camera is off"
      action={<OverlayButton onClick={async () => { await onRetry(); setTried(true); }} icon={<RotateCcw className="h-5 w-5" />}>Turn the camera back on</OverlayButton>}
      footnote={(
        <>
          <p className={hint}>Nothing happens? Click the camera icon in the address bar, allow the camera for this site, then press the button again.</p>
          {tried && onWithout && <WithoutCamera onClick={onWithout} />}
        </>
      )}
    >
      {`Your camera should stay on for the whole ${noun}. It was turned off or disconnected, so your questions are hidden until it’s back.`}
    </BlockOverlay>
  );
}

/** The camera is on but the picture is black: stop here until something shows. */
export function CameraCoveredOverlay({ noun, onWithout }: { noun: Noun; onWithout?: () => void }) {
  // Uncovering a lens takes a moment; still black after that may be a broken camera.
  const [stuck, setStuck] = useState(false);
  useEffect(() => { const id = setTimeout(() => setStuck(true), 15_000); return () => clearTimeout(id); }, []);
  return (
    <BlockOverlay
      icon={<VideoOff className="h-8 w-8" />}
      title="Your camera is covered"
      footnote={(
        <>
          <p className={hint}>This goes away by itself as soon as your camera shows a picture.</p>
          {stuck && onWithout && <WithoutCamera onClick={onWithout} />}
        </>
      )}
    >
      We can&apos;t see anything from your camera, so your questions are hidden. Open its privacy cover, take away anything in front of it, or turn on a light.
    </BlockOverlay>
  );
}

/** The required screen share stopped: stop here until it's shared again. */
export function ScreenOffOverlay({ noun, screen, onShared }: { noun: Noun; screen: ScreenShare; onShared: () => void }) {
  return (
    <BlockOverlay
      icon={<MonitorOff className="h-8 w-8" />}
      title="Share your screen again"
      action={(
        <OverlayButton onClick={async () => { if (await screen.start()) onShared(); }} busy={screen.busy} icon={<Monitor className="h-5 w-5" />}>
          Share entire screen
        </OverlayButton>
      )}
      footnote={screen.problem ? <ScreenProblem problem={screen.problem} tone="light" /> : <p className={hint}>In the window that opens, choose &ldquo;Entire screen&rdquo;, then press Share.</p>}
    >
      This {noun} needs your entire screen shared the whole time. Sharing stopped, so your questions are hidden until you share it again.
    </BlockOverlay>
  );
}

/** A second screen was plugged in mid-attempt: stop here until it's gone. */
export function SecondScreenOverlay({ noun }: { noun: Noun }) {
  return (
    <BlockOverlay
      icon={<MonitorX className="h-8 w-8" />}
      title="Disconnect your second screen"
      footnote={<p className={hint}>This goes away by itself once only one screen is connected.</p>}
    >
      This {noun} must be taken on one screen. Unplug the extra monitor or TV.
    </BlockOverlay>
  );
}

/**
 * Fullscreen is required and they left it: the questions stay covered until
 * they're back. Esc is locked where the browser allows it, but a determined
 * candidate can still leave (holding Esc, the OS), so this is the stop.
 * If their browser won't go fullscreen at all, they can carry on — flagged.
 */
export function FullscreenRequiredOverlay({ noun, onEnter, onCannot }: {
  noun: Noun;
  /** Resolves true once fullscreen. */
  onEnter: () => Promise<boolean>;
  /** Their browser won't go fullscreen even when asked. */
  onCannot: () => void;
}) {
  const [failed, setFailed] = useState(0);
  const [busy, setBusy] = useState(false);
  return (
    <BlockOverlay
      tone="amber"
      icon={<Maximize2 className="h-8 w-8" />}
      title="Return to fullscreen"
      action={(
        <OverlayButton
          onClick={async () => { setBusy(true); const ok = await onEnter(); setBusy(false); if (!ok) setFailed((n) => n + 1); }}
          busy={busy}
          icon={<Maximize2 className="h-5 w-5" />}>
          Go back to fullscreen
        </OverlayButton>
      )}
      footnote={failed > 0 ? (
        <>
          <GoOnWithout onClick={onCannot}>Continue without fullscreen</GoOnWithout>
          <p className={hint}>Your browser didn&apos;t go fullscreen. You can carry on, and the reviewers will see that it couldn&apos;t.</p>
        </>
      ) : (
        <p className={hint}>Pressed Esc by mistake? That&apos;s fine, press the button. The screen sharing bar can stay where it is.</p>
      )}
    >
      This {noun} runs in fullscreen. You left it, so your questions are hidden until you go back.
    </BlockOverlay>
  );
}

/**
 * The connection dropped. Answering carries on: answers are kept on this device
 * and sent as soon as it's back. Not a stop — losing the internet isn't cheating.
 */
export function ConnectionBanner({ online, tone = 'light' }: { online: boolean; tone?: Tone }) {
  if (online) return null;
  return (
    <div role="status" className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${tone === 'dark' ? 'bg-amber-500/15 text-amber-100' : 'bg-amber-50 text-amber-900'}`}>
      <WifiOff className="w-3.5 h-3.5 shrink-0 mt-0.5" />
      <span>You&apos;re offline. Keep going: your answers are saved on this device and sent when the connection is back. The clock keeps running.</span>
    </div>
  );
}

/** A hand-pressed Finish with video answers that didn't send. */
export function UploadProblemDialog({ count, onRetry, onSubmitAnyway }: { count: number; onRetry: () => void; onSubmitAnyway: () => void }) {
  return (
    <BlockOverlay
      tone="amber"
      icon={<AlertTriangle className="h-8 w-8" />}
      title={count === 1 ? 'A recording didn’t send' : `${count} recordings didn’t send`}
      action={(
        <div className="space-y-2">
          <OverlayButton onClick={onRetry} icon={<RotateCcw className="h-5 w-5" />}>Try again</OverlayButton>
          <button type="button" onClick={onSubmitAnyway} className="w-full rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:hover:bg-white/5">
            Submit anyway
          </button>
        </div>
      )}
    >
      Check your connection and try again. If you submit without {count === 1 ? 'it' : 'them'}, this page keeps trying for a few minutes, so keep it open.
    </BlockOverlay>
  );
}

/** What this browser can do, sent when an attempt starts (the server's proctoringRules). */
export { browserCapabilities, deviceProblemFor } from '@/lib/proctoring/capabilities';
