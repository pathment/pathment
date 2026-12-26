'use client';

import { useEffect, type RefObject } from 'react';
import { toast } from 'sonner';
import { talksApi } from '@/lib/services/talks-api';
import { extractSafestreamId, SAFESTREAM_URL } from '@/lib/utils/video';
import { qk, useInvalidate } from '@/lib/query';

const SAVE_EVERY_MS = 10_000;
/** Fired on the window when a player closes after something was saved. */
const TALK_WATCHED = 'pathment:talk-watched';

type Span = [number, number];
interface WatchMessage { source: 'safestream'; type: 'watched'; videoId: string; spans: Span[]; ended: boolean }

/**
 * Saves what SafeStream's player really played, while it plays.
 *
 * The server puts it on the viewer's own tasks that have this talk, and hands a
 * task in once its talks are watched. When they have no such task it says so,
 * and nothing more is sent for this video.
 */
export function useTalkWatch({ talkId, url, frame, playing }: {
  talkId?: string;
  url: string;
  frame: RefObject<HTMLIFrameElement | null>;
  playing: boolean;
}) {
  const invalidate = useInvalidate();

  useEffect(() => {
    const videoId = extractSafestreamId(url);
    if (!playing || !talkId || !videoId) return;
    let waiting: Span[] = [];
    let saving: Promise<void> | null = null;
    let counts = true;
    let saved = false;

    const save = async () => {
      // One at a time: what arrives meanwhile goes with the next.
      if (saving) await saving;
      if (!counts || !waiting.length) return;
      const spans = waiting;
      waiting = [];
      saving = talksApi.watch(talkId, spans)
        .then(({ tasks }) => {
          counts = tasks.length > 0;
          saved ||= counts;
          if (tasks.some((t) => t.handedIn)) toast.success('Watched. This task is done on your side.');
        })
        // Kept for the next save: a lost connection should not cost them the minutes.
        .catch(() => { waiting = [...spans, ...waiting]; })
        .finally(() => { saving = null; });
      await saving;
    };

    const onMessage = (event: MessageEvent<WatchMessage>) => {
      if (event.origin !== new URL(SAFESTREAM_URL).origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type !== 'watched' || event.data.videoId !== videoId || !Array.isArray(event.data.spans)) return;
      waiting.push(...event.data.spans);
      if (event.data.ended) void save();
    };

    window.addEventListener('message', onMessage);
    const timer = window.setInterval(() => void save(), SAVE_EVERY_MS);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      void save().then(() => {
        if (!saved) return;
        void invalidate(qk.me.all, qk.mentee.all, qk.candidate.all, qk.talkPlaylists.all);
        window.dispatchEvent(new Event(TALK_WATCHED));
      });
    };
  }, [talkId, url, frame, playing, invalidate]);
}

/** Runs after a talk was watched, for a screen that loads its own data. */
export function useOnTalkWatched(reload: () => void) {
  useEffect(() => {
    window.addEventListener(TALK_WATCHED, reload);
    return () => window.removeEventListener(TALK_WATCHED, reload);
  }, [reload]);
}
