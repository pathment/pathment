/* eslint-disable @next/next/no-img-element */
import { Loader2, Video } from 'lucide-react';

export interface SafestreamRow {
  url: string;
  title: string;
  detail: string;
  thumbnailUrl: string | null;
  /** Shown at the end of the row, such as "In library". */
  note?: string;
}

/** What SafeStream found, as rows to pick from. */
export function SafestreamList({ rows, loading, error, empty, disabled, onPick }: {
  rows: SafestreamRow[];
  loading: boolean;
  error: string | null;
  empty: string;
  disabled?: boolean;
  onPick: (url: string) => void;
}) {
  if (loading) {
    return <div className="flex justify-center py-6" role="status"><Loader2 className="h-5 w-5 animate-spin text-brand-600" aria-label="Searching SafeStream" /></div>;
  }
  if (error || !rows.length) {
    return <p role={error ? 'alert' : undefined} className="py-6 text-center text-sm text-muted-foreground">{error || empty}</p>;
  }
  return (
    <ul className="space-y-1">
      {rows.map((row) => (
        <li key={row.url}>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPick(row.url)}
            className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-muted disabled:opacity-50"
          >
            {row.thumbnailUrl
              ? <img src={row.thumbnailUrl} alt="" className="h-10 w-16 shrink-0 rounded-md object-cover" />
              : <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Video className="h-4 w-4" /></span>}
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-sm font-medium text-foreground">{row.title}</span>
              <span className="block truncate text-xs text-muted-foreground">{row.detail}</span>
            </span>
            {row.note && <span className="shrink-0 text-xs font-medium text-emerald-600">{row.note}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
