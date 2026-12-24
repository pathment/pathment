/**
 * The camera and the microphone, asked for one at a time, with an answer a
 * person can act on when either is missing.
 *
 * They used to be requested together in one `getUserMedia` call, so a laptop
 * with a working camera and no microphone (or the other way round) got neither,
 * and every failure read "access is needed" — even when access had been given
 * and the device simply isn't there, or another app is holding it.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type MediaDevice = 'camera' | 'mic';

/** Why a device could not be used. */
export type MediaProblem = 'denied' | 'not_found' | 'in_use' | 'insecure' | 'unsupported' | 'unknown';

/** Read a getUserMedia failure as one of the problems above. */
export function mediaProblemOf(error: unknown): MediaProblem {
  const name = String((error as any)?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'not_found';
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'in_use';
  if (name === 'TypeError' && typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure';
  return 'unknown';
}

const NOUN: Record<MediaDevice, string> = { camera: 'camera', mic: 'microphone' };

/** One sentence saying what is wrong and what to do about it. */
export function mediaProblemText(device: MediaDevice, problem: MediaProblem): string {
  const noun = NOUN[device];
  switch (problem) {
    case 'denied':
      return `Your browser is blocking the ${noun}. Click the lock icon next to the address, allow the ${noun} for this site, then try again.`;
    case 'not_found':
      return `No ${noun} was found on this device. Plug one in and try again.`;
    case 'in_use':
      return `Your ${noun} is being used by another app (Zoom, Teams, another tab). Close it and try again.`;
    case 'insecure':
      return `The ${noun} only works on a secure (https) page. Open the link exactly as it was emailed to you.`;
    case 'unsupported':
      return `This browser can’t use a ${noun}. Use Chrome, Edge or Firefox on a computer.`;
    default:
      return `The ${noun} couldn’t be started. Check it works in another app, then try again.`;
  }
}

/**
 * May they carry on without this device, where the attempt allows it? One that
 * is missing, busy or broken: yes. One the browser is blocking is probably
 * there, so they are asked to allow it and check again first.
 */
export const canGoWithout = (problem: MediaProblem, checks: number) => problem !== 'denied' || checks >= 2;

/** Why a device wasn't used, in a reviewer's words (`problem` from a *_unavailable event). */
export const DEVICE_MISSING_TEXT: Record<string, string> = {
  denied: 'blocked in the browser or the computer’s settings',
  not_found: 'none found on the device',
  in_use: 'busy in another app',
  blank: 'black picture',
  frozen: 'frozen picture',
  not_heard: 'no sound picked up',
  stopped: 'stopped working part way',
};

export interface DeviceResult {
  stream: MediaStream | null;
  problem: MediaProblem | null;
}

/** Ask for one device on its own (a specific one when `deviceId` is given). Never throws. */
export async function requestDevice(device: MediaDevice, deviceId?: string): Promise<DeviceResult> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return { stream: null, problem: typeof window !== 'undefined' && window.isSecureContext === false ? 'insecure' : 'unsupported' };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia(
      device === 'camera'
        ? { video: deviceId ? { deviceId: { exact: deviceId } } : true }
        : { audio: { echoCancellation: true, noiseSuppression: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } },
    );
    const tracks = device === 'camera' ? stream.getVideoTracks() : stream.getAudioTracks();
    if (!tracks.length) { stream.getTracks().forEach((t) => t.stop()); return { stream: null, problem: 'not_found' }; }
    return { stream, problem: null };
  } catch (error) {
    return { stream: null, problem: mediaProblemOf(error) };
  }
}

/**
 * Is this connection slow (or the person asked to save data)? Read from the
 * Network Information API where the browser has it; unknown counts as fine.
 */
export function slowConnection(): boolean {
  if (typeof navigator === 'undefined') return false;
  const c = (navigator as any).connection;
  if (!c) return false;
  if (c.saveData) return true;
  return ['slow-2g', '2g', '3g'].includes(String(c.effectiveType || ''));
}
