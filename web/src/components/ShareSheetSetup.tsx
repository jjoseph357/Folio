import React, { useState } from 'react';
import { Check, ChevronDown, Copy, RefreshCw, Share } from 'lucide-react';
import { dropUrl, getDropKey, resetDropKey } from '../services/dropBox';

/**
 * Explains the one-time "Send to Folio" shortcut that puts Folio in the iPad/iPhone share
 * sheet, and shows this device's personal link for it.
 */
export const ShareSheetSetup: React.FC<{ serverOnline: boolean }> = ({ serverOnline }) => {
  const [key, setKey] = useState(() => getDropKey());
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const link = dropUrl(key);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Clipboard blocked: select the text so it can be copied by hand
      const field = document.getElementById('folio-drop-link') as HTMLInputElement | null;
      field?.select();
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <details className="group rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <Share className="h-4 w-4 shrink-0 text-[var(--accent)]" />
        <span className="flex-1">Send PDFs from other apps with the Share button</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-180" />
      </summary>

      <div className="flex flex-col gap-3 px-4 pb-4 text-xs leading-relaxed">
        <p className="text-[var(--text-muted)]">
          iPadOS doesn't list web apps in the share sheet, so a small Apple Shortcut does it.
          You set it up once. After that, in any app with a PDF or picture, tap Share, then{' '}
          <span className="font-semibold text-[var(--text-primary)]">Send to Folio</span>. The
          score is in your library the next time you open Folio on this device.
        </p>

        {!serverOnline && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-amber-600">
            Folio can't reach its server right now, so files sent this way will wait until it can.
          </p>
        )}

        <div>
          <p className="mb-1 font-semibold">Your link for this device</p>
          <div className="flex gap-1.5">
            <input
              id="folio-drop-link"
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={copy}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-2 font-semibold text-[var(--accent-fg)] hover:opacity-90"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            Anyone with this link can send files to your Folio, so keep it to yourself.
          </p>
        </div>

        <div>
          <p className="mb-1 font-semibold">Make the shortcut (about a minute)</p>
          <ol className="list-decimal space-y-1.5 pl-4 text-[var(--text-muted)]">
            <li>
              Open the <span className="text-[var(--text-primary)]">Shortcuts</span> app, tap{' '}
              <span className="text-[var(--text-primary)]">+</span>, and name the new shortcut{' '}
              <span className="text-[var(--text-primary)]">Send to Folio</span>.
            </li>
            <li>
              Open the shortcut's details (the <span className="text-[var(--text-primary)]">ⓘ</span>{' '}
              button, or the arrow next to its name), turn on{' '}
              <span className="text-[var(--text-primary)]">Show in Share Sheet</span>, and set it to
              receive <span className="text-[var(--text-primary)]">PDFs</span> and{' '}
              <span className="text-[var(--text-primary)]">Images</span>.
            </li>
            <li>
              Add the action <span className="text-[var(--text-primary)]">Get Contents of URL</span>{' '}
              and paste your link as its URL.
            </li>
            <li>
              Expand that action: set <span className="text-[var(--text-primary)]">Method</span> to
              POST and <span className="text-[var(--text-primary)]">Request Body</span> to Form. Add a
              field, choose <span className="text-[var(--text-primary)]">File</span>, name it{' '}
              <span className="font-mono text-[var(--text-primary)]">file</span>, and pick{' '}
              <span className="text-[var(--text-primary)]">Shortcut Input</span> as its value.
            </li>
            <li>
              Add <span className="text-[var(--text-primary)]">Show Notification</span> with{' '}
              <span className="text-[var(--text-primary)]">Contents of URL</span>, so you see when
              it's sent.
            </li>
          </ol>
        </div>

        <div className="flex items-center gap-2 pt-1">
          {confirmReset ? (
            <>
              <span className="flex-1 text-[11px] text-[var(--text-muted)]">
                The old link stops working, so the shortcut needs the new one.
              </span>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-xl px-3 py-1.5 font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={() => {
                  setKey(resetDropKey());
                  setConfirmReset(false);
                }}
                className="rounded-xl bg-red-500/10 px-3 py-1.5 font-semibold text-red-500 hover:bg-red-500/15"
              >
                Make new link
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Replace this link
            </button>
          )}
        </div>
      </div>
    </details>
  );
};
