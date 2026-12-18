import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';
import { startAppUpdates } from './services/appUpdate';

startAppUpdates();

// Progressive enhancement fallbacks per Modern Web Guidance
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  import('@oddbird/popover-polyfill');
}

// Safari light-dismiss fallback for <dialog closedby="any">
if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
  const isOutside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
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
