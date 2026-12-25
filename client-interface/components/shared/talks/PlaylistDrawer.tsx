/* eslint-disable @next/next/no-img-element */
'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Check, ChevronDown, ChevronUp, ExternalLink, Loader2, Play, RefreshCw, Trash2, Video, X } from 'lucide-react';
import { Drawer } from '@/components/shared/Drawer';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { TalkPicker } from '@/components/shared/TalkPicker';
import { PlaylistPlayer } from '@/components/shared/talks/PlaylistPlayer';
import { SafestreamList } from '@/components/shared/talks/SafestreamList';
import { useTalkPlaylist } from '@/lib/hooks/useTalkPlaylists';
import { matchingTopic, useSafestreamSeries } from '@/lib/hooks/useSafestream';
import { useDebounce } from '@/lib/hooks/useDebounce';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { qk, useInvalidate } from '@/lib/query';
import type { TalkCategory, TalkItem } from '@/lib/services/talks-api';
import { playlistSummary, talkPlaylistsApi, type TalkPlaylistDetail, type PlaylistPreview } from '@/lib/services/talk-playlists-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { toExternalHref } from '@/lib/utils/url';

const INPUT = 'w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand-500';
const PRIMARY = 'inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50';
const QUIET = 'inline-flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm text-foreground hover:bg-muted disabled:opacity-50';
const LABEL = 'mb-1 block text-sm font-medium text-foreground';
/** Where a playlist was brought in from. */
const sourceName = (url: string) => (/youtu/.test(url) ? 'YouTube' : 'SafeStream');
const LINK = 'text-sm font-medium text-brand-600 hover:underline disabled:opacity-50 dark:text-brand-400';

const topicOptions = (categories: TalkCategory[]) => categories.map((c) => ({ value: c.id, label: c.name }));

function Thumb({ src }: { src: string | null }) {
  return src ? (
    <img src={src} alt="" className="h-10 w-16 shrink-0 rounded-md object-cover" />
  ) : (
    <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Video className="h-4 w-4" /></span>
  );
}

/** One playlist: watch it, and change it when it is yours. */
export function PlaylistDrawer({ id, categories, onClose }: { id: string; categories: TalkCategory[]; onClose: () => void }) {
  const { playlist, loading, error } = useTalkPlaylist(id);
  const [editing, setEditing] = useState(false);
  const [playAt, setPlayAt] = useState<number | 'next' | null>(null);
  const [syncing, setSyncing] = useState(false);
  const confirm = useConfirm();
  const invalidate = useInvalidate();

  if (editing && playlist) {
    return <PlaylistEditor playlist={playlist} categories={categories} onClose={() => setEditing(false)} />;
  }

  const source = playlist?.sourceUrl ? sourceName(playlist.sourceUrl) : '';

  const sync = async () => {
    setSyncing(true);
    try {
      const { added } = await talkPlaylistsApi.sync(id);
      await invalidate(qk.talkPlaylists.all, qk.mentor.talksAll, qk.mentor.talkCategories);
      toast.success(added ? `Added ${added} new ${added === 1 ? 'talk' : 'talks'}` : `Nothing new on ${source}`);
    } catch (e) {
      toast.error(extractApiErrorMessage(e, `Could not update from ${source}`));
    } finally {
      setSyncing(false);
    }
  };

  const remove = async () => {
    if (!playlist || !(await confirm({
      title: 'Delete this playlist?',
      description: `"${playlist.title}" will be removed. Its talks stay in the library.`,
      variant: 'danger',
      confirmLabel: 'Delete',
    }))) return;
    try {
      await talkPlaylistsApi.remove(id);
      toast.success('Playlist deleted');
      onClose();
      await invalidate(qk.talkPlaylists.lists);
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not delete this playlist'));
    }
  };

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        width="lg"
        title={playlist?.title || 'Playlist'}
        subtitle={playlist ? [playlist.category?.name, playlistSummary(playlist)].filter(Boolean).join(' · ') : undefined}
        footer={playlist ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {playlist.canManage && (
              <button type="button" onClick={remove} className="mr-auto inline-flex items-center gap-1.5 text-sm text-rose-600 hover:underline">
                <Trash2 className="h-4 w-4" /> Delete
              </button>
            )}
            {playlist.canManage && <button type="button" className={QUIET} onClick={() => setEditing(true)}>Edit</button>}
            <button type="button" className={PRIMARY} disabled={!playlist.talks.length} onClick={() => setPlayAt('next')}>
              <Play className="h-4 w-4 fill-current" /> {playlist.watchedCount ? 'Continue' : 'Play'}
            </button>
          </div>
        ) : undefined}
      >
        {loading ? (
          <div className="flex justify-center py-16" role="status"><Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-label="Loading playlist" /></div>
        ) : !playlist ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{error || 'Could not open this playlist.'}</p>
        ) : (
          <div className="space-y-4">
            {playlist.description && <p className="line-clamp-4 whitespace-pre-line text-sm text-muted-foreground">{playlist.description}</p>}
            {playlist.sourceUrl && (
              <div className="flex flex-wrap items-center gap-4">
                <a href={toExternalHref(playlist.sourceUrl)} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1.5 ${LINK}`}>
                  Open on {source} <ExternalLink className="h-3.5 w-3.5" />
                </a>
                {playlist.canManage && (
                  <button type="button" onClick={sync} disabled={syncing} className={`inline-flex items-center gap-1.5 ${LINK}`}>
                    {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Update from {source}
                  </button>
                )}
              </div>
            )}
            {playlist.talks.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border py-10 text-center text-sm text-muted-foreground">No talks in this playlist yet.</p>
            ) : (
              <ol className="space-y-1">
                {playlist.talks.map((talk, i) => (
                  <li key={talk.id}>
                    <button type="button" onClick={() => setPlayAt(i)} className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-muted">
                      <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                      <Thumb src={talk.thumbnailUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 text-sm font-medium text-foreground">{talk.title}</span>
                        <span className="text-xs text-muted-foreground">{[talk.speaker, talk.durationMins ? `${talk.durationMins}m` : ''].filter(Boolean).join(' · ')}</span>
                      </span>
                      {talk.watched && <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-600"><Check className="h-3.5 w-3.5" /> Watched</span>}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </Drawer>
      {playlist && playAt !== null && (
        <PlaylistPlayer playlist={playlist} startAt={playAt === 'next' ? undefined : playAt} onClose={() => setPlayAt(null)} />
      )}
    </>
  );
}

/** A new playlist: a series from SafeStream, or built from library talks. */
export function NewPlaylistDrawer({ categories, onClose, onCreated }: {
  categories: TalkCategory[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [from, setFrom] = useState<'safestream' | 'library'>('safestream');
  const [search, setSearch] = useState('');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [preview, setPreview] = useState<PlaylistPreview | null>(null);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const invalidate = useInvalidate();
  const isLink = /^https?:\/\//i.test(search.trim());
  const { series, loading, error } = useSafestreamSeries(useDebounce(isLink ? '' : search.trim(), 300));

  if (from === 'library') {
    return <PlaylistEditor playlist={null} categories={categories} onClose={onClose} onCreated={onCreated} onUseSafestream={() => setFrom('safestream')} />;
  }

  const read = async (link: string) => {
    setBusy('read');
    setProblem(null);
    try {
      const found = await talkPlaylistsApi.preview(link);
      setUrl(link);
      setPreview(found);
      setTitle(found.title);
      setCategoryId(matchingTopic(categories, series.find((s) => s.url === link)?.topic ?? null) ?? '');
    } catch (e) {
      setProblem(extractApiErrorMessage(e, 'Could not read that playlist'));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    try {
      const created = await talkPlaylistsApi.importFrom({ url, title: title.trim(), categoryId });
      await invalidate(qk.talkPlaylists.all, qk.mentor.talksAll, qk.mentor.talkCategories);
      toast.success(`Added "${created.title}" with ${created.talkCount} talks`);
      onCreated(created.id);
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not add that playlist'));
      setBusy(null);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title="New playlist"
      subtitle="A series of talks to give in order"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={QUIET} onClick={onClose}>Cancel</button>
          <button type="button" className={PRIMARY} onClick={save} disabled={!preview || Boolean(preview.existingPlaylist) || !title.trim() || !categoryId || busy !== null}>
            {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Add playlist
          </button>
        </div>
      )}
    >
      <div className="space-y-5">
        {preview ? (
          <button type="button" onClick={() => setPreview(null)} disabled={busy !== null} className={LINK}>Choose another series</button>
        ) : (
          <div>
            <form onSubmit={(e) => { e.preventDefault(); if (isLink) void read(search.trim()); }}>
              <label htmlFor="playlist-search" className={LABEL}>Series on SafeStream</label>
              <div className="flex gap-2">
                <input
                  id="playlist-search"
                  value={search}
                  disabled={busy !== null}
                  onChange={(e) => { setSearch(e.target.value); setProblem(null); }}
                  placeholder="Search, or paste a playlist link…"
                  className={INPUT}
                />
                {isLink && (
                  <button type="submit" className={QUIET} disabled={busy !== null}>
                    {busy === 'read' && <Loader2 className="h-4 w-4 animate-spin" />} Read
                  </button>
                )}
              </div>
            </form>
            {problem && <p role="alert" className="mt-1.5 text-sm text-rose-600">{problem}</p>}
            <button type="button" onClick={() => setFrom('library')} className={`mb-3 mt-2 ${LINK}`}>Or pick talks from the library</button>
            {!isLink && (
              <SafestreamList
                rows={series.map((s) => ({
                  url: s.url,
                  title: s.title,
                  detail: [s.channel, playlistSummary(s)].filter(Boolean).join(' · '),
                  thumbnailUrl: s.thumbnailUrl,
                  note: s.existingPlaylist ? 'Added' : undefined,
                }))}
                loading={loading}
                error={error}
                empty="No series on SafeStream match."
                disabled={busy !== null}
                onPick={(link) => {
                  const existing = series.find((s) => s.url === link)?.existingPlaylist;
                  if (existing) onCreated(existing.id); else void read(link);
                }}
              />
            )}
          </div>
        )}

        {preview && (
          <>
            <div className="rounded-xl border border-border p-4">
              <p className="text-sm font-medium text-foreground">{preview.channel ? `${preview.channel} · ` : ''}{playlistSummary(preview)}</p>
              {preview.truncated && <p className="mt-1 text-sm text-amber-700 dark:text-amber-400">There are more than this. Only the first {preview.talkCount} will be added.</p>}
              <ul className="mt-3 space-y-2">
                {preview.talks.map((talk, i) => (
                  <li key={`${talk.title}-${i}`} className="flex items-center gap-3 text-sm text-foreground">
                    <Thumb src={talk.thumbnailUrl} />
                    <span className="line-clamp-2 min-w-0 flex-1">{talk.title}</span>
                  </li>
                ))}
              </ul>
              {preview.talkCount > preview.talks.length && <p className="mt-2 text-xs text-muted-foreground">and {preview.talkCount - preview.talks.length} more</p>}
            </div>
            {preview.existingPlaylist ? (
              <p className="text-sm text-foreground">
                This one is already here as{' '}
                <button type="button" onClick={() => onCreated(preview.existingPlaylist!.id)} className={LINK}>{preview.existingPlaylist.title}</button>.
              </p>
            ) : (
              <>
                <div>
                  <label htmlFor="playlist-title" className={LABEL}>Name</label>
                  <input id="playlist-title" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
                </div>
                <div>
                  <span className={LABEL}>Topic</span>
                  <SelectMenu ariaLabel="Topic" className="w-full" value={categoryId} onChange={setCategoryId} options={topicOptions(categories)} placeholder="Choose a topic" />
                  <p className="mt-1 text-xs text-muted-foreground">New talks are added to the library under this topic.</p>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

/** Name, topic and the talks in order. `playlist: null` makes a new one. */
function PlaylistEditor({ playlist, categories, onClose, onCreated, onUseSafestream }: {
  playlist: TalkPlaylistDetail | null;
  categories: TalkCategory[];
  onClose: () => void;
  onCreated?: (id: string) => void;
  onUseSafestream?: () => void;
}) {
  const [title, setTitle] = useState(playlist?.title || '');
  const [categoryId, setCategoryId] = useState(playlist?.category?.id || '');
  const [description, setDescription] = useState(playlist?.description || '');
  const [talks, setTalks] = useState<TalkItem[]>(playlist?.talks || []);
  const [saving, setSaving] = useState(false);
  const invalidate = useInvalidate();

  const move = (from: number, to: number) => setTalks((prev) => {
    const next = [...prev];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  });

  const save = async () => {
    setSaving(true);
    try {
      const data = { title: title.trim(), categoryId, description: description.trim(), talkIds: talks.map((t) => t.id) };
      const saved = playlist ? await talkPlaylistsApi.update(playlist.id, data) : await talkPlaylistsApi.create(data);
      await invalidate(qk.talkPlaylists.all);
      toast.success(playlist ? 'Playlist saved' : 'Playlist added');
      if (playlist) onClose(); else onCreated?.(saved.id);
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not save this playlist'));
      setSaving(false);
    }
  };

  const arrow = 'rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30';

  return (
    <Drawer
      open
      onClose={onClose}
      width="lg"
      title={playlist ? 'Edit playlist' : 'New playlist'}
      subtitle="Talks are given in this order"
      footer={(
        <div className="flex justify-end gap-2">
          <button type="button" className={QUIET} onClick={onClose}>Cancel</button>
          <button type="button" className={PRIMARY} onClick={save} disabled={saving || !title.trim() || !categoryId}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
          </button>
        </div>
      )}
    >
      <div className="space-y-5">
        {onUseSafestream && <button type="button" onClick={onUseSafestream} className={LINK}>Choose a series from SafeStream instead</button>}
        <div>
          <label htmlFor="playlist-name" className={LABEL}>Name</label>
          <input id="playlist-name" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Seerah Series" className={INPUT} />
        </div>
        <div>
          <span className={LABEL}>Topic</span>
          <SelectMenu ariaLabel="Topic" className="w-full" value={categoryId} onChange={setCategoryId} options={topicOptions(categories)} placeholder="Choose a topic" />
        </div>
        <div>
          <label htmlFor="playlist-about" className={LABEL}>About <span className="font-normal text-muted-foreground">(optional)</span></label>
          <textarea id="playlist-about" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className={INPUT} />
        </div>
        <div>
          <span className={LABEL}>Talks ({talks.length})</span>
          {talks.length > 0 && (
            <ol className="mb-3 max-h-80 space-y-1 overflow-y-auto rounded-xl border border-border p-1.5">
              {talks.map((talk, i) => (
                <li key={talk.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                  <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={talk.title}>{talk.title}</span>
                  <button type="button" className={arrow} disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move ${talk.title} up`}><ChevronUp className="h-4 w-4" /></button>
                  <button type="button" className={arrow} disabled={i === talks.length - 1} onClick={() => move(i, i + 1)} aria-label={`Move ${talk.title} down`}><ChevronDown className="h-4 w-4" /></button>
                  <button type="button" className={arrow} onClick={() => setTalks((prev) => prev.filter((t) => t.id !== talk.id))} aria-label={`Remove ${talk.title}`}><X className="h-4 w-4" /></button>
                </li>
              ))}
            </ol>
          )}
          <TalkPicker multiple hideSelected value={talks} onChange={(next) => setTalks(next || [])} />
        </div>
      </div>
    </Drawer>
  );
}
