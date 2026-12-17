import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  RefreshCw,
  Share,
} from 'lucide-react';
import { dropUrl, fetchDrops, getDropKey, resetDropKey } from '../services/dropBox';

/**
 * Optional Apple-signed iCloud Shortcut URL (https://www.icloud.com/shortcuts/...).
 * Once set, every iPad/iPhone user gets a 2-tap install (Copy Link & Install -> Paste -> Add)
 * instead of manually assembling the actions in Shortcuts.
 */
const ICLOUD_SHORTCUT_URL = 'https://www.icloud.com/shortcuts/212be0e525374592858be79f8d05975b';

/**
 * Guides iPad/iPhone users through adding "Send to Folio" to their iPadOS Share Sheet.
 */
export const ShareSheetSetup: React.FC<{ serverOnline: boolean }> = ({ serverOnline }) => {
  const [key, setKey] = useState(() => getDropKey());
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');
  const link = dropUrl(key);

  const copyLink = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
      return true;
    } catch {
      const field = document.getElementById('folio-drop-link') as HTMLInputElement | null;
      field?.select();
      return false;
    }
  };

  const handleCopyAndLaunch = async () => {
    await copyLink();
    const targetUrl = ICLOUD_SHORTCUT_URL || 'shortcuts://create-shortcut';
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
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
          Add a <strong className="text-[var(--text-primary)]">Send to Folio</strong> action to your
          iPad Share Sheet once. After that, tap <strong>Share → Send to Folio</strong> in any PDF
          reader and it appears straight in your library.
        </p>

        {!serverOnline && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-amber-500">
            Folio can&apos;t reach its server right now—shared files will import automatically as
            soon as you&apos;re back online.
          </p>
        )}

        {/* Primary 1-tap action: copies personal link AND opens Shortcuts / iCloud Shortcut */}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleCopyAndLaunch}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs hover:opacity-90 active:scale-[0.99]"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            <span>
              {ICLOUD_SHORTCUT_URL
                ? '1. Copy My Link & Install Shortcut'
                : '1. Copy Link & Open Shortcuts App'}
            </span>
          </button>

          <button
            type="button"
            onClick={copyLink}
            title="Copy your personal drop link"
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold hover:bg-[var(--bg-elevated)]"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copied ? 'Copied!' : 'Copy Link'}</span>
          </button>
        </div>

        {/* Personal drop link (collapsed visually to keep UI uncluttered) */}
        <div>
          <input
            id="folio-drop-link"
            readOnly
            aria-label="Your personal Folio drop link"
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-[10px] text-[var(--text-muted)]"
          />
          <p className="mt-1 text-[10px] text-[var(--text-muted)]">
            Private to this device—keep this link to yourself.
          </p>
        </div>

        {ICLOUD_SHORTCUT_URL ? (
          <ol className="list-decimal space-y-1.5 pl-4 text-[var(--text-muted)]">
            <li>
              Tap <strong className="text-[var(--text-primary)]">Set Up Shortcut</strong> when
              Shortcuts opens.
            </li>
            <li>
              Paste your copied link into the box and tap{' '}
              <strong className="text-[var(--text-primary)]">Add Shortcut</strong>.
            </li>
            <li>
              Done! In any PDF reader, tap{' '}
              <strong className="text-[var(--text-primary)]">Share → Send to Folio</strong>.
            </li>
          </ol>
        ) : (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <p className="mb-2 text-[11px] font-semibold">
              One-time setup in Shortcuts (~45 sec):
            </p>
            <ol className="list-decimal space-y-1.5 pl-4 text-[11px] text-[var(--text-muted)]">
              <li>
                Rename the new shortcut to{' '}
                <strong className="text-[var(--text-primary)]">Send to Folio</strong>, tap{' '}
                <strong className="text-[var(--text-primary)]">ⓘ</strong> → turn on{' '}
                <strong className="text-[var(--text-primary)]">Show in Share Sheet</strong>{' '}
                (receive <em>PDFs</em> &amp; <em>Images</em>).
              </li>
              <li>
                Add action{' '}
                <strong className="text-[var(--text-primary)]">Get Contents of URL</strong> → paste
                your copied link.
              </li>
              <li>
                Tap the arrow on that action: set{' '}
                <strong className="text-[var(--text-primary)]">Method = POST</strong>,{' '}
                <strong className="text-[var(--text-primary)]">Request Body = Form</strong>, add a{' '}
                <strong className="text-[var(--text-primary)]">File</strong> field named{' '}
                <code className="rounded bg-[var(--bg-elevated)] px-1 font-mono text-[var(--text-primary)]">
                  file
                </code>{' '}
                = <strong className="text-[var(--text-primary)]">Shortcut Input</strong>.
              </li>
              <li>
                <em>(Optional)</em> Add{' '}
                <strong className="text-[var(--text-primary)]">Show Notification</strong> with{' '}
                <em>Contents of URL</em> for instant confirmation.
              </li>
            </ol>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testState === 'testing'}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-elevated)] disabled:opacity-50"
          >
            {testState === 'ok' ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                <span className="text-emerald-500">Connected &amp; ready</span>
              </>
            ) : testState === 'error' ? (
              <span className="text-red-400">Couldn&apos;t reach server</span>
            ) : testState === 'testing' ? (
              <span>Checking…</span>
            ) : (
              <span>Test Connection</span>
            )}
          </button>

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
      </div>
    </details>
  );
};
