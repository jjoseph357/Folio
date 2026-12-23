import React from 'react';
import { X } from 'lucide-react';

interface WindowHeaderProps {
  /** The id the window's `aria-labelledby` points at. */
  id: string;
  title: React.ReactNode;
  /** A line under the title. */
  note?: React.ReactNode;
  icon?: React.ReactNode;
  /** Other buttons, before the X. */
  children?: React.ReactNode;
  onClose: () => void;
  closeLabel?: string;
  closeDisabled?: boolean;
}

/**
 * The top of every window: its name and the X. It is a sibling of the part that scrolls
 * (`.folio-window-body`), never inside it, so the X is always there.
 */
export const WindowHeader: React.FC<WindowHeaderProps> = ({
  id,
  title,
  note,
  icon,
  children,
  onClose,
  closeLabel = 'Close',
  closeDisabled = false,
}) => (
  <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] py-2 pr-2 pl-5 sm:pr-3 sm:pl-6">
    <div className="mr-1 flex min-w-0 flex-1 items-center gap-2">
      {icon}
      <div className="min-w-0">
        <h1 id={id} className="truncate text-base font-semibold">
          {title}
        </h1>
        {note && <p className="truncate text-[11px] text-[var(--text-muted)]">{note}</p>}
      </div>
    </div>
    {children}
    <button
      type="button"
      onClick={onClose}
      disabled={closeDisabled}
      aria-label={closeLabel}
      title="Close"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
    >
      <X className="h-4 w-4" aria-hidden />
    </button>
  </div>
);
