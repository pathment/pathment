'use client';

import { useEffect, useState } from 'react';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Checks that a device which opened is actually working, and that the
 * candidate is on one screen.
 *
 * A camera can open and still send nothing useful: a privacy shutter, a
 * covered lens, a virtual camera with no source, a driver that hands over
 * black frames. A microphone can open and record silence: muted in hardware,
 * the wrong input picked. The browser calls both "working", so the setup
 * step looks at the picture and listens for a voice before the clock starts.
 */

// ── Camera picture ────────────────────────────────────────────────────────────

export interface FrameStats {
  /** Average brightness, 0..255. */
  mean: number;
  /** How much the brightness varies across the frame (standard deviation). */
  spread: number;
}

/** Brightness of an RGBA frame, sampling every `step`-th pixel. */
export function frameStats(data: ArrayLike<number>, step = 4): FrameStats {
  let n = 0; let sum = 0; let sumSq = 0;
  for (let i = 0; i + 2 < data.length; i += 4 * step) {
    const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += y; sumSq += y * y; n += 1;
  }
  if (!n) return { mean: 0, spread: 0 };
  const mean = sum / n;
  return { mean, spread: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) };
}

/** A frame with nothing in it: almost black, or one flat colour (a shutter, a placeholder). */
export const isBlankFrame = (s: FrameStats) => s.mean < 18 || s.spread < 4;

/** Average per-pixel change between two frames of the same size, 0..255. */
export function frameDifference(a: ArrayLike<number>, b: ArrayLike<number>, step = 8): number {
  const len = Math.min(a.length, b.length);
  let n = 0; let sum = 0;
  for (let i = 0; i + 2 < len; i += 4 * step) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    n += 3;
  }
  return n ? sum / n : 0;
}

/** What the camera picture looks like: still being looked at, fine, black, or frozen. */
export type PictureState = 'checking' | 'ok' | 'blank' | 'frozen';

/**
 * Watch a camera stream and say whether the picture is real.
 *
 * Samples a small copy of the frame four times a second. Blank for two
 * seconds straight reads as `blank`; not a single pixel changing for four
 * seconds reads as `frozen` (a live sensor always has some noise). Either
 * recovers to `ok` the moment a real picture arrives.
 */
export function useCameraPicture(stream: MediaStream | null): PictureState {
  // Keyed on the stream, so a new camera starts at "checking" without a reset.
  const [found, setFound] = useState<{ stream: MediaStream | null; state: PictureState }>({ stream: null, state: 'checking' });

  useEffect(() => {
    const track = stream?.getVideoTracks()[0];
    if (!track || typeof document === 'undefined') return;
    let last: PictureState = 'checking';
    const set = (s: PictureState) => { if (last !== s) { last = s; setFound({ stream, state: s }); } };

    const video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    video.play().catch(() => { });
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 48;
    const ctx = canvas.getContext('2d', { willReadFrequently: true } as any) as CanvasRenderingContext2D | null;

    let blankSince = 0; let stillSince = 0; let good = 0;
    let prev: Uint8ClampedArray | null = null;
    const started = Date.now();
    const id = setInterval(() => {
      if (!ctx || video.readyState < 2) {
        // No frames at all after five seconds: as good as black.
        if (Date.now() - started > 5000) set('blank');
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const now = Date.now();
      const blank = isBlankFrame(frameStats(frame, 1));
      const moved = prev ? frameDifference(prev, frame, 1) > 0.15 : true;
      prev = new Uint8ClampedArray(frame);
      blankSince = blank ? (blankSince || now) : 0;
      stillSince = moved ? 0 : (stillSince || now);
      if (blankSince && now - blankSince >= 2000) { good = 0; set('blank'); return; }
      if (stillSince && now - stillSince >= 4000) { good = 0; set('frozen'); return; }
      if (!blank && moved) { good += 1; if (good >= 3) set('ok'); }
    }, 250);

    return () => { clearInterval(id); video.srcObject = null; };
  }, [stream]);

  return stream && found.stream === stream ? found.state : 'checking';
}

/** One sentence saying what is wrong with the picture and what to do. */
export function pictureProblemText(state: PictureState): string {
  if (state === 'blank') return 'Your camera is on, but the picture is black. Open the camera’s privacy shutter or slide cover, make sure nothing covers the lens, or pick another camera below.';
  if (state === 'frozen') return 'Your camera picture isn’t moving. Close other apps that use the camera, pick another camera below, or unplug it and plug it back in.';
  return '';
}

// ── Microphone ────────────────────────────────────────────────────────────────

/** Loudness (0..1, the same curve as useAudioLevel) that counts as hearing a voice. */
export const HEARD_LEVEL = 0.32;

/**
 * Has the microphone picked up a voice yet? Listens to the stream itself and
 * latches true once the level stays above HEARD_LEVEL for a moment. A new
 * stream (another mic picked) starts over.
 */
export function useMicHeard(stream: MediaStream | null): boolean {
  const [heardOn, setHeardOn] = useState<MediaStream | null>(null);
  useEffect(() => {
    if (!stream || !stream.getAudioTracks().length || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    let loud = 0;
    const id = setInterval(() => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) { const v = (data[i] - 128) / 128; sum += v * v; }
      const level = Math.min(1, Math.sqrt(Math.sqrt(sum / data.length)) * 1.8);
      loud = level >= HEARD_LEVEL ? loud + 1 : 0;
      if (loud >= 3) { setHeardOn(stream); clearInterval(id); }
    }, 60);
    return () => {
      clearInterval(id);
      try { source.disconnect(); } catch { /* noop */ }
      try { void ctx.close(); } catch { /* noop */ }
    };
  }, [stream]);
  return !!stream && heardOn === stream;
}

// ── Screens ───────────────────────────────────────────────────────────────────

/**
 * Is a second screen extending the desktop? `true`, `false`, or `null` when
 * the browser can't tell (Firefox, Safari). Read from `screen.isExtended`
 * (Chrome and Edge 100+), which needs no permission, and kept current: it
 * fires when a monitor is plugged in or out. A mirrored (duplicated) display
 * is not extended, which is fine: it shows the same thing.
 */
export function useSecondScreen(): boolean | null {
  const read = (): boolean | null => {
    if (typeof window === 'undefined') return null;
    const v = (window.screen as any)?.isExtended;
    return typeof v === 'boolean' ? v : null;
  };
  const [extended, setExtended] = useState<boolean | null>(read);
  useEffect(() => {
    const s = window.screen as any;
    if (typeof s?.isExtended !== 'boolean') return;
    const onChange = () => setExtended(read());
    s.addEventListener?.('change', onChange);
    // Some builds only fire on resize when a monitor comes or goes.
    window.addEventListener('resize', onChange);
    const id = setInterval(onChange, 3000);
    return () => { s.removeEventListener?.('change', onChange); window.removeEventListener('resize', onChange); clearInterval(id); };
  }, []);
  return extended;
}

// ── Choosing a device ────────────────────────────────────────────────────────

export interface DeviceOption { deviceId: string; label: string }

/** The cameras or microphones on this device (labels show once permission is given). */
export async function listDevices(kind: 'videoinput' | 'audioinput'): Promise<DeviceOption[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all
      .filter((d) => d.kind === kind && d.deviceId)
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${kind === 'videoinput' ? 'Camera' : 'Microphone'} ${i + 1}` }));
  } catch { return []; }
}
