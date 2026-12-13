import { ipcMain } from 'electron';
import type { LibraryState, PlayerState, RemoteCommandPayload } from '@metflix/shared';
import { CatalogSyncService } from '../services/catalogSync';

const defaultPlayerState: PlayerState = {
  status: 'idle',
  mediaId: null,
  title: null,
  positionSec: 0,
  durationSec: 0,
  volume: 100,
};

export interface MainServices {
  catalogSync: CatalogSyncService;
}

export function registerIpcHandlers(services?: MainServices): MainServices {
  const catalogSync = services?.catalogSync ?? new CatalogSyncService();

  ipcMain.handle('metflix:library:get', async (): Promise<LibraryState> => {
    return catalogSync.getState();
  });

  ipcMain.handle('metflix:library:refresh', async (): Promise<LibraryState> => {
    try {
      const { state } = await catalogSync.sync();
      return state;
    } catch {
      return catalogSync.getState();
    }
  });

  ipcMain.handle('metflix:player:get', async (): Promise<PlayerState> => {
    return defaultPlayerState;
  });

  ipcMain.handle(
    'metflix:command:send',
    async (_event, payload: RemoteCommandPayload): Promise<void> => {
      void payload.command;
    },
  );

  return { catalogSync };
}
