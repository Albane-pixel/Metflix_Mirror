import { useEffect, useState } from 'react';
import type { LibraryState } from '@metflix/shared';
import type { MetflixBridge } from '../preload';

declare global {
  interface Window {
    metflix?: MetflixBridge;
  }
}

const initialState: LibraryState = {
  items: [],
  isOffline: false,
  lastSyncedAt: null,
  catalogVersion: null,
};

export function App() {
  const [library, setLibrary] = useState<LibraryState>(initialState);

  useEffect(() => {
    let active = true;
    window.metflix
      ?.getLibraryState()
      .then((state) => {
        if (active) {
          setLibrary(state);
        }
      })
      .catch(() => {
        // Keep initial state when running outside Electron preload
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main>
      <h1>Metflix Desktop</h1>
      <p>Status: {library.isOffline ? 'Offline' : 'Ready'}</p>
      <p>Items: {library.items.length}</p>
    </main>
  );
}

export default App;
