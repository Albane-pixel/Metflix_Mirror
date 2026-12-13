export type MediaType = 'movie' | 'series' | 'video' | 'music';

export interface MediaItem {
  id: string;
  type: MediaType;
  title: string;
  year?: number;
  durationSec?: number;
  synopsis?: string;
  posterUrl?: string;
  cachedPosterPath?: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  artist?: string;
  album?: string;
  updatedAt: string;
}

export interface CatalogResponse {
  version: string;
  items: MediaItem[];
}

export interface LibraryState {
  items: MediaItem[];
  isOffline: boolean;
  lastSyncedAt: string | null;
  catalogVersion: string | null;
}
