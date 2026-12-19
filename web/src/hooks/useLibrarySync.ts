import { useEffect, useSyncExternalStore } from 'react';
import { librarySync, type LibrarySyncState } from '../services/sync/librarySync';

/** Library sync's state, and sync started once the library has loaded. */
export function useLibrarySync(ready: boolean, onLibraryChanged: () => void): LibrarySyncState {
  const state = useSyncExternalStore(librarySync.subscribe, librarySync.getState);
  useEffect(() => {
    if (!ready) return;
    return librarySync.start(onLibraryChanged);
  }, [ready, onLibraryChanged]);
  return state;
}
