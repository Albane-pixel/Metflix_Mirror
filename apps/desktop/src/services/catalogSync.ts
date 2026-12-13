import type { CatalogResponse, LibraryState, MediaItem } from '@metflix/shared';
import type { CatalogCacheStore } from './catalogCache';

export interface CatalogDiff {
  added: MediaItem[];
  updated: MediaItem[];
  removedIds: string[];
}

export function computeCatalogDiff(
  previousItems: MediaItem[],
  incomingItems: MediaItem[],
): CatalogDiff {
  const prevMap = new Map(previousItems.map((item) => [item.id, item]));
  const nextIds = new Set(incomingItems.map((item) => item.id));

  const added: MediaItem[] = [];
  const updated: MediaItem[] = [];

  for (const item of incomingItems) {
    const existing = prevMap.get(item.id);
    if (!existing) {
      added.push(item);
    } else if (existing.updatedAt !== item.updatedAt || existing.title !== item.title) {
      updated.push(item);
    }
  }

  const removedIds = previousItems
    .filter((item) => !nextIds.has(item.id))
    .map((item) => item.id);

  return { added, updated, removedIds };
}

export class CatalogSyncService {
  private serverUrl: string;
  private readonly cacheStore?: CatalogCacheStore;
  private state: LibraryState = {
    items: [],
    isOffline: false,
    lastSyncedAt: null,
    catalogVersion: null,
  };

  constructor(
    serverUrl = process.env.METFLIX_SERVER_URL ?? 'http://localhost:3000',
    cacheStore?: CatalogCacheStore,
  ) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.cacheStore = cacheStore;
  }

  setServerUrl(url: string): void {
    this.serverUrl = url.replace(/\/+$/, '');
  }

  getServerUrl(): string {
    return this.serverUrl;
  }

  getState(): LibraryState {
    return this.state;
  }

  setInitialItems(items: MediaItem[], catalogVersion: string | null = null): void {
    this.state = {
      ...this.state,
      items,
      catalogVersion,
    };
  }

  async hydrateFromCache(): Promise<LibraryState | null> {
    if (!this.cacheStore) {
      return null;
    }

    const cached = await this.cacheStore.load();
    if (cached) {
      this.state = cached;
    }
    return cached;
  }

  async sync(): Promise<{ state: LibraryState; diff: CatalogDiff }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(`${this.serverUrl}/api/catalog`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        throw new Error(`Server responded with HTTP ${response.status}`);
      }

      const payload = (await response.json()) as CatalogResponse;
      const incomingItems = Array.isArray(payload.items) ? payload.items : [];
      const diff = computeCatalogDiff(this.state.items, incomingItems);

      this.state = {
        items: incomingItems,
        isOffline: false,
        lastSyncedAt: new Date().toISOString(),
        catalogVersion: payload.version ?? null,
      };

      if (this.cacheStore) {
        await this.cacheStore.save(this.state);
      }

      return { state: this.state, diff };
    } catch (error) {
      const cached = this.state.items.length === 0 ? await this.hydrateFromCache() : null;
      this.state = {
        ...(cached ?? this.state),
        isOffline: true,
      };
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
