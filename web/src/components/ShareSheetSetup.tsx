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
import { dropUrl, fetchDrops, getDropKey, noteDropBoxUse, resetDropKey } from '../services/dropBox';

/**
 * Apple-signed "Send to Folio" iCloud Shortcut (zero private keys, zero Import Questions).
 * Uses "If there's no input: Get Clipboard", so tapping the single button below copies the
 * device's private link and opens the Shortcut—users just tap "Add Shortcut" and tap the
 * "Send to Folio" tile once to connect automatically without switching back to Folio.
 */
const ICLOUD_SHORTCUT_URL = 'https://www.icloud.com/shortcuts/b8ac1729e03d4283988a794d273f37ed';

export const ShareSheetSetup: React.FC<{ serverOnline: boolean }> = ({ serverOnline }) => {
  const [key, setKey] = useState(() => getDropKey());
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');

  const link = dropUrl(key);
  const reconnectHref = `shortcuts://run-shortcut?name=${encodeURIComponent('Send to Folio')}&input=text&text=${encodeURIComponent(link)}`;

  const copyLinkReliable = async (): Promise<void> => {
    noteDropBoxUse();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
      } else {
        throw new Error('fallback');
      }
    } catch {
      const ta = document.createElement('textarea');
      ta.value = link;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, link.length);
      try {
        document.execCommand('copy');
      } catch {
        // Ignore if copy blocked
      }
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  };

  const handleInstallShortcut = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    await copyLinkReliable();
    // Navigate only AFTER clipboard write has settled so Shortcuts reads the fresh link reliably
    window.location.href = ICLOUD_SHORTCUT_URL;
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
          Share Sheet once—then tap{' '}
          <strong className="text-[var(--text-primary)]">Share → Send to Folio</strong> in any PDF
          reader, Files, or Safari.
        </p>

        {!serverOnline && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-amber-500">
            Folio can&apos;t reach its server right now—shared files will import automatically as
            soon as you&apos;re back online.
          </p>
        )}

        {/* Single-button install: awaits clipboard copy BEFORE launching the signed iCloud Shortcut */}
        <a
          href={ICLOUD_SHORTCUT_URL}
          onClick={handleInstallShortcut}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition-opacity hover:opacity-90 active:scale-[0.99]"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
          <span>Install &ldquo;Send to Folio&rdquo; Shortcut</span>
        </a>

        <ol className="list-decimal space-y-1 pl-4 text-[11px] text-[var(--text-muted)]">
          <li>
            Tap the button above, then tap{' '}
            <strong className="text-[var(--text-primary)]">Add Shortcut</strong>.
          </li>
          <li>
            Right inside Shortcuts, tap the new{' '}
            <strong className="text-[var(--text-primary)]">Send to Folio</strong> tile once to run
            it (connects automatically from your clipboard—no pasting needed).
          </li>
          <li>
            Done! When sharing any PDF or image, scroll down to the{' '}
            <strong className="text-[var(--text-primary)]">Actions</strong> list and tap{' '}
            <strong className="text-[var(--text-primary)]">Send to Folio</strong> (tip: tap{' '}
            <strong className="text-[var(--text-primary)]">Edit Actions…</strong> at the bottom to
            favorite it so it stays at the top).
          </li>
        </ol>

        {needsReconnect && (
          <a
            href={reconnectHref}
            onClick={() => setNeedsReconnect(false)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/50 bg-[var(--accent)]/12 px-3 py-2 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/20"
          >
            <Link2 className="h-3.5 w-3.5 shrink-0" />
            <span>Update Shortcut with New Link</span>
          </a>
        )}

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
              onClick={copyLinkReliable}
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

            <a
              href={reconnectHref}
              title="Re-link an already-installed Send to Folio shortcut"
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-elevated)]"
            >
              <Link2 className="h-3 w-3 text-[var(--text-muted)]" />
              <span>Reconnect</span>
            </a>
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
                  setNeedsReconnect(true);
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
