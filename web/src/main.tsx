import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';
import { startAppUpdates } from './services/appUpdate';
import { startWindowFit } from './services/windowFit';

startAppUpdates();
startWindowFit();

// Progressive enhancement fallbacks per Modern Web Guidance
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  import('@oddbird/popover-polyfill');
}

const isOutside = (e: PointerEvent, dialog: HTMLDialogElement) => {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
};

// A tap outside a window closes it, and that's all it does. On a touch screen the click comes
// after the finger lifts, when the window is already gone, so it would land on whatever was
// behind it (a score card, a friend's Send button in the window below) — drop that click.
{
  let dismissedBy: { dialog: HTMLDialogElement; timer: number } | null = null;
  const disarm = () => {
    if (dismissedBy) window.clearTimeout(dismissedBy.timer);
    dismissedBy = null;
  };
  document.addEventListener(
    'pointerdown',
    (e) => {
      disarm();
      const target = e.target;
      if (
        target instanceof HTMLDialogElement &&
        target.open &&
        target.getAttribute('closedby') === 'any' &&
        isOutside(e, target)
      ) {
        dismissedBy = { dialog: target, timer: window.setTimeout(disarm, 1500) };
      }
    },
    true,
  );
  window.addEventListener(
    'click',
    (e) => {
      if (!dismissedBy) return;
      const { dialog } = dismissedBy;
      disarm();
      // A mouse click outside lands on the window's own backdrop, which does nothing. A click
      // from the keyboard (detail 0) is a new action, not the end of that tap.
      if (e.target === dialog || e.detail === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}

// Safari light-dismiss fallback for <dialog closedby="any">
if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
  let pressedDialog: HTMLDialogElement | null = null;
  document.addEventListener('pointerdown', (e) => {
    const target = e.target;
    if (
      target instanceof HTMLDialogElement &&
      target.open &&
      target.getAttribute('closedby') === 'any' &&
      isOutside(e, target)
    ) {
      pressedDialog = target;
    } else {
      pressedDialog = null;
    }
  });
  document.addEventListener('pointerup', (e) => {
    if (pressedDialog && pressedDialog.open && isOutside(e, pressedDialog)) {
      pressedDialog.close();
    }
    pressedDialog = null;
  });
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full items-center justify-center p-6 text-center">
          <div className="max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
            <p className="text-sm font-semibold text-red-500">Folio hit an unexpected error</p>
            <p className="mt-2 break-words text-xs text-[var(--text-muted)]">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)]"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
