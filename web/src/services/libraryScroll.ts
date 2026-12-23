/**
 * The library scrolls in a box of its own under its header; the page itself never scrolls.
 *
 * With the page scrolling and the header fixed over it, iPadOS drew a blur of whatever was
 * passing under the status bar, and could lose the header's picture in a fast swipe. Here no
 * score is ever behind either, and the header isn't pinned to anything that moves.
 */
export const libraryScroller = (): HTMLElement | null =>
  // (Not the one in the picture of the library shown while the app starts.)
  document.querySelector<HTMLElement>('#root .library-scroll');

/** How far down the library is scrolled. */
export const libraryScrollTop = (): number => libraryScroller()?.scrollTop ?? 0;
