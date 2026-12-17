import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Link2,
  RefreshCw,
  Share,
} from 'lucide-react';
import { dropUrl, fetchDrops, getDropKey, resetDropKey } from '../services/dropBox';

/**
 * Apple-signed "Send to Folio" iCloud Shortcut (zero private keys, zero Import Questions).
 * Users install it in 1 tap, then tap "Connect to My Folio" to automatically save their
 * device's private drop link via the shortcuts://run-shortcut URL scheme.
 */
const ICLOUD_SHORTCUT_URL = 'https://www.icloud.com/shortcuts/e11e2b352b8b455d81e6a947e354433c';

export const ShareSheetSetup: React.FC<{ serverOnline: boolean }> = ({ serverOnline }) => {
  const [key, setKey] = useState(() => getDropKey());
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');

  const link = dropUrl(key);
  const connectShortcutHref = `shortcuts://run-shortcut?name=${encodeURIComponent('Send to Folio')}&input=text&text=${encodeURIComponent(link)}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      const field = document.getElementById('folio-drop-link') as HTMLInputElement | null;
      field?.select();
    }
  };

  const handleTestConnection = async () => {
    setTestState('testing');
    try {
      await fetchDrops(key);
      setTestState('ok');
      window.setTimeout(() => setTestState('idle'), 3000);
    } catch {
      setTestState('error');
    }
  };

  return (
    <details className="group rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <Share className="h-4 w-4 shrink-0 text-[var(--accent)]" />
        <span className="flex-1">Send PDFs from iPad Share Sheet</span>
        <span className="rounded-full bg-[var(--accent)]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
          iPad / iPhone
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-180" />
      </summary>

      <div className="flex flex-col gap-3 px-4 pb-4 text-xs leading-relaxed">
        <p className="text-[var(--text-muted)]">
          Add <strong className="text-[var(--text-primary)]">Send to Folio</strong> to your iPad
          Share Sheet in 2 taps—no editing or copy-pasting needed. After that, tap{' '}
          <strong className="text-[var(--text-primary)]">Share → Send to Folio</strong> in any PDF
          reader, Files, or Safari.
        </p>

        {!serverOnline && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-amber-500">
            Folio can&apos;t reach its server right now—shared files will import automatically as
            soon as you&apos;re back online.
          </p>
        )}

        {/* 2-tap zero-paste setup */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <a
            href={ICLOUD_SHORTCUT_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] shadow-xs transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span>1. Install Shortcut</span>
          </a>

          <a
            href={connectShortcutHref}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition-opacity hover:opacity-90 active:scale-[0.99]"
          >
            <Link2 className="h-3.5 w-3.5 shrink-0" />
            <span>2. Connect to My Folio</span>
          </a>
        </div>

        <ol className="list-decimal space-y-1 pl-4 text-[11px] text-[var(--text-muted)]">
          <li>
            Tap <strong className="text-[var(--text-primary)]">1. Install Shortcut</strong> → tap{' '}
            <strong className="text-[var(--text-primary)]">Add Shortcut</strong>.
          </li>
          <li>
            Return to Folio and tap{' '}
            <strong className="text-[var(--text-primary)]">2. Connect to My Folio</strong> (saves
            this device&apos;s private link automatically).
          </li>
          <li>
            Done! Tap <strong className="text-[var(--text-primary)]">Share → Send to Folio</strong>{' '}
            on any PDF or sheet music image.
          </li>
        </ol>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testState === 'testing'}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-elevated)] disabled:opacity-50"
            >
              {testState === 'ok' ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                  <span className="text-emerald-500">Connected</span>
                </>
              ) : testState === 'error' ? (
                <span className="text-red-400">Offline</span>
              ) : testState === 'testing' ? (
                <span>Checking…</span>
              ) : (
                <span>Test Server</span>
              )}
            </button>

            <button
              type="button"
              onClick={copyLink}
              title="Copy your private drop link"
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-elevated)]"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-500" />
              ) : (
                <Copy className="h-3 w-3 text-[var(--text-muted)]" />
              )}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
          </div>

          {confirmReset ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-xl px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={() => {
                  setKey(resetDropKey());
                  setConfirmReset(false);
                  setTestState('idle');
                }}
                className="rounded-xl bg-red-500/10 px-2.5 py-1 text-[11px] font-semibold text-red-500 hover:bg-red-500/15"
              >
                Confirm New Link
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
            >
              <RefreshCw className="h-3 w-3" />
              Replace link
            </button>
          )}
        </div>

        <input id="folio-drop-link" readOnly value={link} className="sr-only" tabIndex={-1} />
      </div>
    </details>
  );
};
