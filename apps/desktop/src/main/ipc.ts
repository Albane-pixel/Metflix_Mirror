import { ipcMain } from 'electron';
import type { LibraryState, PlayerState, RemoteCommandPayload } from '@metflix/shared';

const defaultLibraryState: LibraryState = {
  items: [],
  isOffline: false,
  lastSyncedAt: null,
  catalogVersion: null,
};

const defaultPlayerState: PlayerState = {
  status: 'idle',
  mediaId: null,
  title: null,
  positionSec: 0,
  durationSec: 0,
  volume: 100,
};

export function registerIpcHandlers(): void {
  ipcMain.handle('metflix:library:get', async (): Promise<LibraryState> => {
    return defaultLibraryState;
  });

  ipcMain.handle('metflix:library:refresh', async (): Promise<LibraryState> => {
    return {
      ...defaultLibraryState,
      lastSyncedAt: new Date().toISOString(),
    };
  });

  ipcMain.handle('metflix:player:get', async (): Promise<PlayerState> => {
    return defaultPlayerState;
  });

  ipcMain.handle(
    'metflix:command:send',
    async (_event, _payload: RemoteCommandPayload): Promise<void> => {
      // Wired to player and navigation services in upcoming sub-issues
    },
  );
}
