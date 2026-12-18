import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Download,
  Loader2,
  Send,
  Share2,
  Upload,
  X,
} from 'lucide-react';
import { canShareFileType, shareLabel } from '../utils/shareSupport';
import {
  exportFullLibrary,
  formatBackupBytes,
  describeLibraryImport,
  importFullLibrary,
  type LibraryExportResult,
} from '../services/libraryBackup';

interface LibraryBackupModalProps {
  open: boolean;
  scoreCount: number;
  playlistCount: number;
  onLibraryRestored: (summary: string) => Promise<void>;
  /** Opens "Send your library" (to a friend, or as a file without your private data). */
  onSendToFriend: () => void;
  onClose: () => void;
}

export const LibraryBackupModal: React.FC<LibraryBackupModalProps> = ({
  open,
  scoreCount,
  playlistCount,
  onLibraryRestored,
  onSendToFriend,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [busyMode, setBusyMode] = useState<'export' | 'import' | null>(null);
  const [progress, setProgress] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<LibraryExportResult | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setProgress('');
      setStatusMessage(null);
      setError(null);
      setLastExport(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const triggerDownload = (result: LibraryExportResult) => {
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = result.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const handleExport = async (preferShare = false) => {
    if (scoreCount === 0) return;
    setBusyMode('export');
    setError(null);
    setStatusMessage(null);
    try {
      const result = await exportFullLibrary(setProgress);
      setLastExport(result);

      let shared = false;
      if (preferShare && typeof navigator !== 'undefined' && navigator.share) {
        const file = new File([result.blob], result.filename, {
          type: 'application/octet-stream',
        });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({
              title: 'Folio Library Backup',
              text: `${result.scoreCount} scores from Folio`,
              files: [file],
            });
            shared = true;
          } catch (err) {
            if ((err as DOMException)?.name === 'AbortError') {
              setStatusMessage('Share cancelled — you can still download the backup file below.');
              return;
            }
          }
        }
      }

      if (!shared) {
        triggerDownload(result);
      }

      setStatusMessage(
        `Exported ${result.scoreCount} file${result.scoreCount === 1 ? '' : 's'} (${formatBackupBytes(result.totalBytes)}). Open Folio on your new URL or device and choose Import Backup.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setBusyMode(null);
      setProgress('');
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    setBusyMode('import');
    setError(null);
    setStatusMessage(null);
    try {
      const res = await importFullLibrary(file, setProgress);
      const summary = describeLibraryImport(res);
      setStatusMessage(summary);
      await onLibraryRestored(summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusyMode(null);
      setProgress('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Only where the share sheet really takes a .foliolib (Safari does; Chrome on Windows
  // doesn't, and there the button would just download again).
  const canShareFiles = canShareFileType('library.foliolib', 'application/octet-stream');

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="backup-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,480px)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
        <div className="flex items-center gap-2">
          <ArrowLeftRight className="h-4 w-4 text-[var(--accent)]" />
          <h2 id="backup-title" className="text-sm font-semibold">
            Transfer &amp; Backup Library
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={busyMode !== null}
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] disabled:opacity-40"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex flex-col gap-4 p-5">
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          Move your entire library between URLs or devices in one file—includes all PDFs,
          imported images, annotations, jump buttons, flip timelines, playlists, tags, and
          practice history.
        </p>

        {/* Export Section */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold">1. Export Entire Library</h3>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {scoreCount} file{scoreCount === 1 ? '' : 's'}
                {playlistCount > 0
                  ? ` · ${playlistCount} playlist${playlistCount === 1 ? '' : 's'}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={scoreCount === 0 || busyMode !== null}
              onClick={() => handleExport(false)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {busyMode === 'export' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>Download All ({scoreCount})</span>
            </button>

            {canShareFiles && (
              <button
                type="button"
                disabled={scoreCount === 0 || busyMode !== null}
                onClick={() => handleExport(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
              >
                <Share2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>{shareLabel()}</span>
              </button>
            )}
          </div>

          <p className="mt-2 text-[11px] text-[var(--text-muted)]">
            This is for your own devices: it includes your playlists, favourites and practice
            history.
          </p>

          {lastExport && busyMode === null && (
            <button
              type="button"
              onClick={() => triggerDownload(lastExport)}
              className="mt-2 text-[11px] font-medium text-[var(--accent)] hover:underline"
            >
              Download {lastExport.filename} again ({formatBackupBytes(lastExport.totalBytes)})
            </button>
          )}
        </div>

        {/* Give it to someone else */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          <h3 className="text-xs font-semibold">Give your library to a friend</h3>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Every score with your markings, tags and layout, sent straight to their Folio or as a
            file. Your playlists and practice history stay private.
          </p>
          <button
            type="button"
            disabled={scoreCount === 0 || busyMode !== null}
            onClick={onSendToFriend}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>Send to a friend…</span>
          </button>
        </div>

        {/* Import Section */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          <h3 className="text-xs font-semibold">2. Restore on New URL or Device</h3>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Pick your <code className="font-mono">.foliolib</code> backup file. Existing files
            are kept safely and duplicates are skipped automatically.
          </p>

          {/* Omit `accept` so iOS/iPadOS Files app never grays out custom `.foliolib` files */}
          <input
            ref={fileInputRef}
            type="file"
            onChange={(e) => handleImportFile(e.target.files?.[0])}
            className="hidden"
          />

          <button
            type="button"
            disabled={busyMode !== null}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-40"
          >
            {busyMode === 'import' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
            )}
            <span>Import Library Backup (.foliolib)</span>
          </button>
        </div>

        {progress && (
          <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
            <span className="truncate">{progress}</span>
          </div>
        )}

        {statusMessage && (
          <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-400">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{statusMessage}</span>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-400">
            {error}
          </div>
        )}
      </div>
    </dialog>
  );
};
