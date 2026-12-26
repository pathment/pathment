import { apiClient } from './api-client';
import type { TalkItem } from './talks-api';

/** A video in SafeStream's reviewed library, and its talk here if there is one. */
export interface SafestreamVideo {
  url: string;
  title: string;
  channel: string | null;
  thumbnailUrl: string | null;
  durationMins: number | null;
  topic: string | null;
  talk: TalkItem | null;
}

export interface SafestreamSeries {
  url: string;
  title: string;
  description: string | null;
  channel: string | null;
  thumbnailUrl: string | null;
  topic: string | null;
  talkCount: number;
  totalMins: number;
  existingPlaylist: { id: string; title: string } | null;
}

const query = (search: string) => (search ? `?search=${encodeURIComponent(search)}` : '');

export const safestreamApi = {
  videos: (search: string) =>
    apiClient.get<{ data: { videos: SafestreamVideo[] } }>(`/talks/safestream${query(search)}`).then((res) => res.data.videos),
  series: (search: string) =>
    apiClient.get<{ data: { series: SafestreamSeries[] } }>(`/talk-playlists/safestream${query(search)}`).then((res) => res.data.series),
};
