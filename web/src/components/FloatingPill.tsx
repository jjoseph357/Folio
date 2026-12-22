import type { ReactNode } from 'react';
import { X } from 'lucide-react';

/** A small button floating over the library, with an X that puts it away when it can wait. */
export function FloatingPill({
  className,
  onClick,
  onHide,
  hideLabel,
  children,
}: {
  /** Where it sits. */
  className: string;
  onClick: () => void;
  onHide?: () => void;
  hideLabel?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`fixed z-40 inline-flex max-w-[calc(100vw-2rem)] items-stretch rounded-full bg-[var(--bg-surface)] text-xs font-semibold shadow-xl ring-1 ring-[var(--accent)]/40 ${className}`}
    >
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full py-2 pl-3.5 active:scale-95 pointer-coarse:min-h-11 ${
          onHide ? 'pr-1.5' : 'pr-3.5'
        }`}
      >
        {children}
      </button>
      {onHide && (
        <button
          type="button"
          onClick={onHide}
          aria-label={hideLabel}
          title={hideLabel}
          className="inline-flex w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-95 pointer-coarse:w-11"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
