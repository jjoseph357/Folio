import React, { useEffect, useRef, useState } from 'react';
import { PlusSquare, Share, Smartphone, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DISMISS_KEY = 'folio-install-banner-dismissed-v1';

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches
  );
}

function detectPlatform(): { isMobileOrTablet: boolean; isIos: boolean; isSafari: boolean } {
  if (typeof navigator === 'undefined') {
    return { isMobileOrTablet: false, isIos: false, isSafari: false };
  }
  const ua = navigator.userAgent || '';
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  const isIos = /iPhone|iPad|iPod/i.test(ua) || isIpadOs;
  const isAndroid = /Android/i.test(ua);
  const isCoarsePointer =
    typeof window !== 'undefined' &&
    window.matchMedia('(pointer: coarse)').matches &&
    window.innerWidth <= 1180;
  const isSafari =
    isIos &&
    /Safari/i.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);

  return {
    isMobileOrTablet: isIos || isAndroid || isCoarsePointer,
    isIos,
    isSafari,
  };
}

export const InstallAppBanner: React.FC = () => {
  const [standalone, setStandalone] = useState<boolean>(isRunningStandalone);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(DISMISS_KEY);
      if (!raw) return false;
      // Re-surface only after 14 days if dismissed
      return Date.now() - Number(raw) < 14 * 24 * 60 * 60 * 1000;
    } catch {
      return false;
    }
  });
  const [iosGuideOpen, setIosGuideOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const guideDialogRef = useRef<HTMLDialogElement | null>(null);

  const platform = detectPlatform();

  useEffect(() => {
    const media = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(isRunningStandalone());
    media.addEventListener?.('change', onDisplayChange);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setStandalone(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      media.removeEventListener?.('change', onDisplayChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    const dialog = guideDialogRef.current;
    if (!dialog) return;
    if (iosGuideOpen && !dialog.open) {
      dialog.showModal();
    } else if (!iosGuideOpen && dialog.open) {
      dialog.close();
    }
  }, [iosGuideOpen]);

  // Never show when already launched from the Home Screen / installed app
  if (standalone) return null;

  // Show on mobile/tablet OR whenever the browser offers a native PWA install prompt
  const shouldShow = !dismissed && (platform.isMobileOrTablet || deferredPrompt !== null);
  if (!shouldShow) return null;

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      setInstalling(true);
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setStandalone(true);
        }
        setDeferredPrompt(null);
      } finally {
        setInstalling(false);
      }
      return;
    }
    setIosGuideOpen(true);
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <>
      <div data-install-banner className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-xs">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)]">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold">Add Folio to Home Screen</p>
            <p className="truncate text-[11px] text-[var(--text-muted)]">
              Full-screen sheet music, instant launch &amp; offline access
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={installing}
            onClick={handleInstallClick}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition-opacity hover:opacity-90 active:scale-95 disabled:opacity-50"
          >
            <PlusSquare className="h-3.5 w-3.5" />
            <span>{installing ? 'Installing…' : 'Add'}</span>
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss install banner"
            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <dialog
        ref={guideDialogRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-labelledby="install-guide-title"
        onClose={() => setIosGuideOpen(false)}
        className="folio-dialog !max-w-[min(92vw,390px)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h2 id="install-guide-title" className="text-sm font-semibold">
            Add Folio to Home Screen
          </h2>
          <button
            type="button"
            onClick={() => setIosGuideOpen(false)}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 p-5 text-xs">
          {platform.isIos ? (
            <>
              <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--accent-fg)]">
                  1
                </span>
                <div className="leading-relaxed">
                  <p className="font-semibold">
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-semibold">
                      <Share className="h-3 w-3 text-[var(--accent)]" /> Share
                    </span>{' '}
                    button in your browser toolbar
                  </p>
                  {!platform.isSafari && (
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                      Tip: Works best in Safari (or Chrome on iOS 16.4+).
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--accent-fg)]">
                  2
                </span>
                <div className="leading-relaxed">
                  <p className="font-semibold">
                    Scroll down and tap{' '}
                    <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-semibold">
                      <PlusSquare className="h-3 w-3 text-[var(--accent)]" /> Add to Home Screen
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    Then tap <strong>Add</strong> in the top-right corner. Folio will open full-screen
                    like a native app.
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 leading-relaxed">
              <p className="font-semibold">Install from your browser menu</p>
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                Open your browser&apos;s menu (<strong>⋮</strong> or <strong>Share</strong>) and tap{' '}
                <strong>Install app</strong> or <strong>Add to Home screen</strong>.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={() => setIosGuideOpen(false)}
            className="mt-1 w-full rounded-xl bg-[var(--accent)] py-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
          >
            Got it
          </button>
        </div>
      </dialog>
    </>
  );
};
