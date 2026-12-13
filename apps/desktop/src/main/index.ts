import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers } from './ipc';
import { CatalogCacheStore } from '../services/catalogCache';
import { CatalogSyncService } from '../services/catalogSync';
import { createMainWindow } from './window';

const cacheStore = new CatalogCacheStore(app.getPath('userData'));
const catalogSync = new CatalogSyncService(undefined, cacheStore);

app.whenReady().then(async () => {
  registerIpcHandlers({ catalogSync });
  await catalogSync.hydrateFromCache();
  void catalogSync.sync().catch(() => {
    // Offline mode remains active with cached catalog if server is unreachable
  });
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
