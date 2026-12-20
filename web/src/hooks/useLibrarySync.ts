import { useEffect } from 'react';
import { librarySync } from '../services/sync/librarySync';

/**
 * Starts library sync once the library has loaded. It doesn't watch sync's state: the few
 * places that show it (LibrarySyncPill, LibrarySyncCard) do, so progress re-renders only them.
 */
export function useStartLibrarySync(ready: boolean, onLibraryChanged: () => void): void {
  useEffect(() => {
    if (!ready) return;
    return librarySync.start(onLibraryChanged);
  }, [ready, onLibraryChanged]);
}
