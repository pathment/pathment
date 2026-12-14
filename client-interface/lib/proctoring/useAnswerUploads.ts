'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clampFraction, uploadVideoAnswer, type VideoUploadEndpoints } from '@/lib/proctoring/videoUpload';
import { forgetTake, keepTake, takesFor } from '@/lib/proctoring/recordingStore';

export type RecordingKind = 'voice' | 'video';

export interface UploadStatus {
  kind: RecordingKind;
  state: 'uploading' | 'saved' | 'failed';
  /** 0–1 while uploading (video only; voice is small enough not to need it). */
  progress: number;
  /** Where it landed, once saved. */
  url?: string | null;
}

/** A refusal retrying won't fix (the session closed, the question is wrong). */
const isFinal = (e: unknown) => {
  const status = (e as { response?: { status?: number } })?.response?.status;
  return !!status && status >= 400 && status < 500 && status !== 408 && status !== 429;
};

/** Where a recording goes: video through the shared uploader, voice by `voice` (interviews only). */
export interface AnswerUploadTargets {
  video: VideoUploadEndpoints;
  voice?: (sessionId: string, questionId: string, blob: Blob) => Promise<{ data?: { audioUrl?: string } }>;
}

/**
 * Every recorded answer of an attempt on its way to the host.
 *
 * - One question's uploads run one after another, so when a candidate records
 *   again the newer take always lands last (the server replaces the older one).
 * - Each upload retries with a growing pause; a clip that never makes it stays
 *   held here, and `flush` tries all of them again before submitting.
 * - When the connection comes back, anything still held is sent again by itself.
 * - While anything is unsent, closing or reloading the tab asks first.
 * - With a `storageKey`, an unsent recording is also kept on the device
 *   (IndexedDB), so a reload, a crash or a dead battery on a slow connection
 *   doesn't lose it: it comes back (`restored`) and is sent the next time the
 *   attempt opens.
 * - Offline, it doesn't spend its retries against a dead connection: it
 *   waits, and the connection coming back sends it.
 */
export function useAnswerUploads(
  targets: AnswerUploadTargets,
  { storageKey = null, sessionId = null }: { storageKey?: string | null; sessionId?: string | null } = {},
) {
  const storeRef = useRef(storageKey);
  useEffect(() => { storeRef.current = storageKey; }, [storageKey]);
  const [restored, setRestored] = useState<Record<string, { kind: RecordingKind; blob: Blob }>>({});
  const targetsRef = useRef(targets);
  useEffect(() => { targetsRef.current = targets; }, [targets]);
  const [status, setStatus] = useState<Record<string, UploadStatus>>({});
  const held = useRef(new Map<string, { kind: RecordingKind; blob: Blob }>());
  const chains = useRef(new Map<string, Promise<boolean>>());
  const [unsent, setUnsent] = useState(0);
  const sync = () => setUnsent(held.current.size);
  const lastSession = useRef<string | null>(null);

  const patch = (questionId: string, next: Partial<UploadStatus> & { kind: RecordingKind }) =>
    // Never over 100%, and never backwards while the same send is running.
    setStatus((cur) => {
      const prev = cur[questionId] ?? { progress: 0, state: 'uploading' as const };
      const merged = { ...prev, ...next };
      if (next.progress !== undefined) {
        const p = clampFraction(next.progress);
        merged.progress = next.state === 'uploading' && prev.state === 'uploading' && p > 0 ? Math.max(prev.progress, p) : p;
      }
      return { ...cur, [questionId]: merged };
    });

  const sendOnce = useCallback(async (sessionId: string, questionId: string, kind: RecordingKind, blob: Blob) => {
    const { video, voice } = targetsRef.current;
    if (kind === 'video') {
      return uploadVideoAnswer(video, sessionId, questionId, blob, (f) => patch(questionId, { kind, state: 'uploading', progress: f }));
    }
    if (!voice) throw new Error('No voice upload here');
    const res = await voice(sessionId, questionId, blob);
    return res?.data?.audioUrl ?? null;
  }, []);

  /** Upload one recording (replacing any earlier take of the same question). Resolves true when stored. */
  const upload = useCallback((sessionId: string, questionId: string, kind: RecordingKind, blob: Blob, attempts = 3): Promise<boolean> => {
    held.current.set(questionId, { kind, blob });
    lastSession.current = sessionId;
    sync();
    const scope = storeRef.current;
    if (scope) void keepTake(scope, questionId, kind, blob);
    const run = async () => {
      // A newer take arrived while we waited our turn: let that one go instead.
      if (held.current.get(questionId)?.blob !== blob) return true;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        // No connection: stop here; coming back online sends it again.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
        patch(questionId, { kind, state: 'uploading', progress: 0 });
        try {
          const url = await sendOnce(sessionId, questionId, kind, blob);
          if (held.current.get(questionId)?.blob === blob) {
            held.current.delete(questionId);
            if (storeRef.current) void forgetTake(storeRef.current, questionId);
          }
          sync();
          patch(questionId, { kind, state: 'saved', progress: 1, url });
          return true;
        } catch (e) {
          if (isFinal(e)) break;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      patch(questionId, { kind, state: 'failed', progress: 0 });
      return false;
    };
    const next = (chains.current.get(questionId) ?? Promise.resolve(true)).then(run, run);
    chains.current.set(questionId, next);
    return next;
  }, [sendOnce]);

  /**
   * Wait for everything in flight, then try whatever is still held once more.
   * Returns the questions whose recordings still didn't make it.
   */
  const flush = useCallback(async (sessionId: string): Promise<{ questionId: string; kind: RecordingKind }[]> => {
    await Promise.all(Array.from(chains.current.values()).map((p) => p.catch(() => false)));
    for (const [questionId, { kind, blob }] of Array.from(held.current.entries())) {
      await upload(sessionId, questionId, kind, blob, 2);
    }
    return Array.from(held.current.entries()).map(([questionId, { kind }]) => ({ questionId, kind }));
  }, [upload]);

  /** Give up on a question's recording (they chose to submit without it). */
  const drop = useCallback((questionId: string) => {
    held.current.delete(questionId);
    if (storeRef.current) void forgetTake(storeRef.current, questionId);
    sync();
  }, []);

  // Opening the attempt again: whatever never reached the server comes back
  // from the device, is shown as theirs, and is sent.
  useEffect(() => {
    // Only once there is an attempt to send to (an attempt not started yet
    // would refuse the upload, and nothing would ask again).
    if (!storageKey || !sessionId) return;
    let cancelled = false;
    void takesFor(storageKey).then((rows) => {
      if (cancelled || !rows.length) return;
      const back: Record<string, { kind: RecordingKind; blob: Blob }> = {};
      for (const row of rows) {
        if (held.current.has(row.questionId)) continue;
        back[row.questionId] = { kind: row.kind, blob: row.blob };
      }
      if (!Object.keys(back).length) return;
      setRestored((cur) => ({ ...cur, ...back }));
      for (const [questionId, { kind, blob }] of Object.entries(back)) void upload(sessionId, questionId, kind, blob);
    });
    return () => { cancelled = true; };
  }, [storageKey, sessionId, upload]);

  // Back online: send what's still held, without waiting for Finish.
  useEffect(() => {
    if (!unsent) return;
    const retry = () => { if (lastSession.current) void flush(lastSession.current); };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unsent, flush]);

  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  return { status, upload, flush, drop, unsent, restored };
}
