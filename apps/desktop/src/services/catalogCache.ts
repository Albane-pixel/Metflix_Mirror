import fs from 'node:fs/promises';
import path from 'node:path';
import type { LibraryState, MediaItem } from '@metflix/shared';

export interface PersistedCatalogCache {
  items: MediaItem[];
  catalogVersion: string | null;
  lastSyncedAt: string | null;
  savedAt: string;
}

export class CatalogCacheStore {
  private readonly cacheFilePath: string;

  constructor(cacheDir: string) {
    this.cacheFilePath = path.join(cacheDir, 'catalog-cache.json');
  }

  getFilePath(): string {
    return this.cacheFilePath;
  }

  async load(): Promise<LibraryState | null> {
    try {
      const raw = await fs.readFile(this.cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedCatalogCache>;

      if (!Array.isArray(parsed.items)) {
        return null;
      }

      return {
        items: parsed.items,
        isOffline: true,
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
        catalogVersion:
          typeof parsed.catalogVersion === 'string' ? parsed.catalogVersion : null,
      };
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async save(state: LibraryState): Promise<void> {
    await fs.mkdir(path.dirname(this.cacheFilePath), { recursive: true });
    const payload: PersistedCatalogCache = {
      items: state.items,
      catalogVersion: state.catalogVersion,
      lastSyncedAt: state.lastSyncedAt,
      savedAt: new Date().toISOString(),
    };

    const tempPath = `${this.cacheFilePath}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    await fs.rename(tempPath, this.cacheFilePath);
  }

  async clear(): Promise<void> {
    try {
      await fs.unlink(this.cacheFilePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        throw error;
      }
    }
  }
}
