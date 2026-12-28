import { ChevronLeft, ChevronRight } from 'lucide-react';

/** A round button with its margin. With less room than this beside the pages, it is a slim tab. */
const ROUND = 56;

/** How wide a tab at the edge of the stage is, to lie clear of the pages; null where a round button fits. */
export function edgeTabWidth(room: number): number | null {
  // The line around it takes one point more.
  return room >= ROUND ? null : Math.max(12, Math.min(22, Math.floor(room) - 1));
}

interface TurnArrowProps {
  to: 'previous' | 'next';
  /** Free space beside the pages, in points. */
  room: number;
  onTurn: () => void;
}

/**
 * Turns the pages, from beside them: what can be seen of it never lies over a note. A tab at the
 * edge of the stage can still be hit as easily, as a press on the page there turns it as well.
 */
export function TurnArrow({ to, room, onTurn }: TurnArrowProps) {
  const next = to === 'next';
  const tab = edgeTabWidth(room);
  const round = tab === null;
  const Icon = next ? ChevronRight : ChevronLeft;
  return (
    <button
      type="button"
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        e.stopPropagation();
        onTurn();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail === 0) onTurn();
      }}
      aria-label={next ? 'Next spread' : 'Previous spread'}
      title={next ? 'Next page' : 'Previous page'}
      className={`group absolute top-1/2 z-20 flex -translate-y-1/2 items-center text-[var(--text-primary)] ${
        round ? `h-11 w-11 ${next ? 'right-3' : 'left-3'}` : `h-16 w-11 ${next ? 'right-0 justify-end' : 'left-0'}`
      }`}
    >
      <span
        style={tab === null ? undefined : { width: tab }}
        className={`flex h-full items-center justify-center overflow-hidden bg-[var(--bg-surface)]/92 shadow-md ring-1 ring-[var(--border-subtle)] group-hover:bg-[var(--bg-surface)] group-active:scale-95 ${
          round ? 'w-full rounded-full' : next ? 'rounded-l-lg' : 'rounded-r-lg'
        }`}
      >
        <Icon className="h-5 w-5 shrink-0" aria-hidden />
      </span>
    </button>
  );
}
