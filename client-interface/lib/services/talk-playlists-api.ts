import { apiClient } from './api-client';
import type { TalkItem } from './talks-api';

/** A series of library talks in a set order ("Seerah Series"). */
export interface TalkPlaylist {
  id: string;
  title: string;
  description: string | null;
  /** The topic: one of the library's categories. */
  category: { id: string; name: string } | null;
  /** Set when it came from a YouTube playlist, so it can be updated from there. */
  sourceUrl: string | null;
  thumbnailUrl: string | null;
  talkCount: number;
  totalMins: number;
  /** How many of its talks the viewer has finished. */
  watchedCount: number;
  creatorName: string | null;
  canManage: boolean;
  createdAt: string;
}

export interface PlaylistTalk extends TalkItem { watched: boolean }
export interface TalkPlaylistDetail extends TalkPlaylist { talks: PlaylistTalk[] }

export interface PlaylistInput {
  title: string;
  description?: string;
  categoryId: string;
  /** The whole series, in order. */
  talkIds?: string[];
}

export interface YoutubePlaylistPreview {
  title: string;
  description: string | null;
  channel: string | null;
  talkCount: number;
  /** YouTube has more videos than one playlist here can hold. */
  truncated: boolean;
  totalMins: number;
  talks: { title: string; durationMins: number | null; thumbnailUrl: string | null }[];
  existingPlaylist: { id: string; title: string } | null;
}

interface Envelope<T> { data: T }
type DetailResponse = Envelope<{ playlist: TalkPlaylistDetail }>;
const one = (res: DetailResponse) => res.data.playlist;

export const talkPlaylistsApi = {
  list: (params: { search?: string; categoryId?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.categoryId) qs.set('categoryId', params.categoryId);
    const query = qs.toString();
    return apiClient
      .get<Envelope<{ playlists: TalkPlaylist[] }>>(`/talk-playlists${query ? `?${query}` : ''}`)
      .then((res) => res.data.playlists);
  },
  get: (id: string) => apiClient.get<DetailResponse>(`/talk-playlists/${id}`).then(one),
  previewYoutube: (url: string) =>
    apiClient
      .get<Envelope<{ preview: YoutubePlaylistPreview }>>(`/talk-playlists/youtube-preview?url=${encodeURIComponent(url)}`)
      .then((res) => res.data.preview),
  importYoutube: (data: { url: string; title?: string; categoryId: string }) =>
    apiClient.post<DetailResponse>('/talk-playlists/youtube', data).then(one),
  create: (data: PlaylistInput) => apiClient.post<DetailResponse>('/talk-playlists', data).then(one),
  update: (id: string, data: Partial<PlaylistInput>) =>
    apiClient.patch<DetailResponse>(`/talk-playlists/${id}`, data).then(one),
  addTalk: (id: string, talkId: string) =>
    apiClient.post<DetailResponse>(`/talk-playlists/${id}/talks`, { talkId }).then(one),
  syncYoutube: (id: string) =>
    apiClient
      .post<Envelope<{ playlist: TalkPlaylistDetail; added: number }>>(`/talk-playlists/${id}/sync`, {})
      .then((res) => res.data),
  remove: (id: string) => apiClient.delete(`/talk-playlists/${id}`),
};

/** "12 talks · 5h 20m" */
export function playlistSummary(p: { talkCount: number; totalMins: number }) {
  const hours = Math.floor(p.totalMins / 60);
  const mins = p.totalMins % 60;
  const time = [hours ? `${hours}h` : '', mins ? `${mins}m` : ''].filter(Boolean).join(' ');
  return [`${p.talkCount} ${p.talkCount === 1 ? 'talk' : 'talks'}`, time].filter(Boolean).join(' · ');
}
