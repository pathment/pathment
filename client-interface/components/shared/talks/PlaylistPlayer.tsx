'use client';

import { useState } from 'react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { VideoPlayerModal } from '@/components/shared/VideoPlayerModal';
import type { TalkPlaylistDetail } from '@/lib/services/talk-playlists-api';

/** A series playing, with its other talks beside it. Opens on the first unwatched one. */
export function PlaylistPlayer({ playlist, startAt, onClose }: {
  playlist: TalkPlaylistDetail;
  startAt?: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(() => startAt ?? Math.max(0, playlist.talks.findIndex((t) => !t.watched)));
  const talk = playlist.talks[index];
  if (!talk) return null;
  const step = 'inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40';

  return (
    <VideoPlayerModal
      open
      onClose={onClose}
      title={talk.title}
      speaker={talk.speaker}
      url={talk.url}
      talkId={talk.id}
      aside={(
        <>
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{playlist.title}</p>
              <p className="text-xs text-slate-400">{index + 1} of {playlist.talks.length}</p>
            </div>
            <div className="flex shrink-0 gap-1">
              <button type="button" className={step} disabled={index === 0} onClick={() => setIndex(index - 1)} aria-label="Previous talk">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button type="button" className={step} disabled={index === playlist.talks.length - 1} onClick={() => setIndex(index + 1)} aria-label="Next talk">
                Next <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
          <ol className="min-h-0 flex-1 overflow-y-auto p-2">
            {playlist.talks.map((t, i) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-current={i === index}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left ${i === index ? 'bg-slate-800' : 'hover:bg-slate-800/60'}`}
                >
                  <span className="w-5 shrink-0 pt-px text-right text-xs tabular-nums text-slate-400">
                    {t.watched ? <Check className="ml-auto h-3.5 w-3.5 text-emerald-400" aria-label="Watched" /> : i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`line-clamp-2 text-xs ${i === index ? 'font-semibold text-white' : 'text-slate-200'}`}>{t.title}</span>
                    {t.durationMins ? <span className="text-[11px] text-slate-400">{t.durationMins}m</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    />
  );
}
