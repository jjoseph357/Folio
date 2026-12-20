import { createContext } from 'react';

/**
 * True while a score is open over the library. The library stays built and laid out under
 * it, just not drawn, so going back only has to draw it again; meanwhile it doesn't redraw for
 * anything (App freezes its props), and it saves its place to put it back on the way out.
 */
export const LibraryCoveredContext = createContext(false);
