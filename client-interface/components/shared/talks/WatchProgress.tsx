import { Check } from 'lucide-react';

export interface TalkWatchProgress {
  talkId: string;
  title: string;
  watchedMins: number;
  totalMins: number;
  percent: number;
  done: boolean;
}

/** How much of each talk was really played, as the player measured it. */
export function WatchProgress({ watch, className = '' }: { watch?: TalkWatchProgress[]; className?: string }) {
  if (!watch?.length) return null;
  return (
    <ul className={`space-y-2.5 ${className}`} aria-label="Talks watched">
      {watch.map((talk) => (
        <li key={talk.talkId}>
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="min-w-0 truncate font-medium text-foreground">{talk.title}</span>
            <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
              {talk.done && <Check className="h-3 w-3 text-emerald-600" aria-hidden />}
              {talk.done ? `Watched, ${talk.totalMins} min` : `${talk.watchedMins} of ${talk.totalMins} min`}
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
            <div className={`h-full rounded-full ${talk.done ? 'bg-emerald-600' : 'bg-brand-600'}`} style={{ width: `${talk.percent}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
