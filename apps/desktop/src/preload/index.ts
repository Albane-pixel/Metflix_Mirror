import { contextBridge, ipcRenderer } from 'electron';
import type { LibraryState, PlayerState, RemoteCommandPayload } from '@metflix/shared';

export interface MetflixBridge {
  getLibraryState: () => Promise<LibraryState>;
  refreshCatalog: () => Promise<LibraryState>;
  getPlayerState: () => Promise<PlayerState>;
  sendCommand: (payload: RemoteCommandPayload) => Promise<void>;
  onPlayerStateChange: (callback: (state: PlayerState) => void) => () => void;
}

const metflixApi: MetflixBridge = {
  getLibraryState: () => ipcRenderer.invoke('metflix:library:get'),
  refreshCatalog: () => ipcRenderer.invoke('metflix:library:refresh'),
  getPlayerState: () => ipcRenderer.invoke('metflix:player:get'),
  sendCommand: (payload) => ipcRenderer.invoke('metflix:command:send', payload),
  onPlayerStateChange: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: PlayerState) => {
      callback(state);
    };
    ipcRenderer.on('metflix:player:state', listener);
    return () => {
      ipcRenderer.removeListener('metflix:player:state', listener);
    };
  },
};

contextBridge.exposeInMainWorld('metflix', metflixApi);
