import React, { useEffect, useRef } from 'react';
import { Check, Mic, X } from 'lucide-react';
import type { MicReading } from '../services/handsFree';
import type { Signal } from '../utils/signal';

/** What Folio made of the last page turned. */
export interface LearnNote {
  page: number;
  result: 'learned' | 'repeats' | 'quiet';
}

/** How loud it is, written straight to the element: nothing else draws again. */
export function MicLevel({ reading, className = '' }: { reading: Signal<MicReading>; className?: string }) {
  const bar = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const show = () => {
      if (bar.current) bar.current.style.transform = `scaleX(${reading.get().level.toFixed(2)})`;
    };
    show();
    return reading.subscribe(show);
  }, [reading]);
  return (
    <span aria-hidden className={`block overflow-hidden rounded-full bg-[var(--bg-elevated)] ${className}`}>
      <span ref={bar} className="block h-full w-full origin-left rounded-full bg-emerald-500" />
    </span>
  );
}

const NOTES: Record<LearnNote['result'], (page: number) => string> = {
  learned: (page) => `Page ${page} learned.`,
  repeats: (page) => `Page ${page} learned. Its ending comes earlier on the page too, so it may turn early.`,
  quiet: (page) => `Page ${page} not learned: too little was heard.`,
};

interface LearnTurnsBarProps {
  /** The page whose ending comes next; null on the last one. */
  page: number | null;
  note: LearnNote | null;
  /** The microphone is on, but nothing comes from it. */
  deaf: boolean;
  reading: Signal<MicReading>;
  onDone: () => void;
}

/** Over the music while Folio learns the page turns: play, turn as usual, tap Done. */
export const LearnTurnsBar: React.FC<LearnTurnsBarProps> = ({ page, note, deaf, reading, onDone }) => (
  <div
    role="group"
    aria-label="Learning page turns"
    onClick={(e) => e.stopPropagation()}
    onPointerDown={(e) => e.stopPropagation()}
    onPointerUp={(e) => e.stopPropagation()}
    className="absolute top-3 left-1/2 z-40 flex w-max max-w-[94vw] -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pr-1.5 pl-3.5 text-[var(--text-primary)] shadow-lg"
  >
    <Mic className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
    <div className="flex min-w-0 flex-col gap-1">
      <p aria-live="polite" className="text-xs leading-snug">
        {deaf ? (
          <strong className="font-semibold">The microphone hears nothing. Tap Done, then turn it on again.</strong>
        ) : (
          <>
            {note && <span className="text-[var(--text-muted)]">{NOTES[note.result](note.page)} </span>}
            <strong className="font-semibold">
              {page === null ? 'Last page. Tap Done.' : `Play page ${page}, then turn it as usual.`}
            </strong>
          </>
        )}
      </p>
      <MicLevel reading={reading} className="h-1.5 w-full" />
    </div>
    <button
      type="button"
      onClick={onDone}
      className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-fg)] pointer-coarse:min-h-11"
    >
      {deaf ? <X className="h-3.5 w-3.5" aria-hidden /> : <Check className="h-3.5 w-3.5" aria-hidden />} Done
    </button>
  </div>
);
