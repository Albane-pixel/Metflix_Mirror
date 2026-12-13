import { app, BrowserWindow } from 'electron';
import { registerIpcHandlers } from './ipc';
import { CatalogSyncService } from '../services/catalogSync';
import { createMainWindow } from './window';

const catalogSync = new CatalogSyncService();

app.whenReady().then(() => {
  registerIpcHandlers({ catalogSync });
  void catalogSync.sync().catch(() => {
    // Offline fallback will load persisted catalog in upcoming sub-issues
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
