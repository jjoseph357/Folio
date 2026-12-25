import React, { useEffect, useRef, useState } from 'react';
import { CloudUpload, Download, Share2 } from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import { exportAnnotatedPdf } from '../wasm/engine';
import { countPdfMarks } from '../services/duplicates';
import { afterPaint } from '../utils/afterPaint';
import {
  isCloudConnected,
  uploadCloudPdf,
  type CloudProvider,
} from '../services/cloudStorage';
import type { ScoreRecord } from '../types/score';

interface ExportDialogProps {
  open: boolean;
  score: ScoreRecord;
  pdfBytes: Uint8Array | null;
  onClose: () => void;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  score,
  pdfBytes,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [applyFlipOrder, setApplyFlipOrder] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasCustomOrder = Boolean(
    score.layout.flipOrder && score.layout.flipOrder.length > 0,
  );
  const annotationCount = countPdfMarks(score);
  const gdriveConnected = isCloudConnected('google-drive');
  const dropboxConnected = isCloudConnected('dropbox');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setIncludeAnnotations(score.annotationsVisible);
      setApplyFlipOrder(false);
      setStatus(null);
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, score.annotationsVisible]);

  const buildExportBytes = (): { bytes: Uint8Array; filename: string } => {
    if (!pdfBytes) throw new Error('Score PDF not loaded');
    const safeTitle = score.title
      .replace(/[^a-zA-Z0-9 _-]/g, '')
      .trim()
      .replace(/\s+/g, '_');
    const suffix = includeAnnotations && annotationCount > 0 ? '_annotated' : '';
    const filename = `${safeTitle || 'score'}${suffix}.pdf`;

    if (!includeAnnotations && !applyFlipOrder) {
      return { bytes: pdfBytes, filename };
    }

    try {
      const exported = exportAnnotatedPdf(pdfBytes, score.annotations, {
        includeAnnotations,
        customPageOrder: applyFlipOrder ? score.layout.flipOrder : null,
      });
      return { bytes: exported, filename };
    } catch {
      // Fallback for owner-encrypted or exotic PDF structures that lopdf cannot rewrite directly
      if (!includeAnnotations && !applyFlipOrder) {
        return { bytes: pdfBytes, filename };
      }
      throw new Error(
        'This source PDF uses encryption/compression that prevented vector rewriting. Uncheck annotations to export the original PDF, or use Share → .folio bundle to keep all annotations.',
      );
    }
  };

  const toBlob = (bytes: Uint8Array): Blob => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Blob([copy.buffer], { type: 'application/pdf' });
  };

  const handleDownload = async () => {
    setExporting(true);
    setError(null);
    try {
      await afterPaint();
      const { bytes, filename } = buildExportBytes();
      const url = URL.createObjectURL(toBlob(bytes));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const handleCloudUpload = async (provider: CloudProvider) => {
    setExporting(true);
    setError(null);
    setStatus(null);
    try {
      await afterPaint();
      const { bytes, filename } = buildExportBytes();
      await uploadCloudPdf(provider, filename, bytes);
      setStatus(
        `Uploaded "${filename}" to ${
          provider === 'google-drive' ? 'Google Drive' : 'Dropbox'
        }!`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cloud upload failed');
    } finally {
      setExporting(false);
    }
  };

  const handleShare = async () => {
    setExporting(true);
    setError(null);
    try {
      await afterPaint();
      const { bytes, filename } = buildExportBytes();
      const file = new File([toBlob(bytes)], filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: score.title, files: [file] });
        onClose();
      } else {
        await handleDownload();
      }
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Share failed');
      }
    } finally {
      setExporting(false);
    }
  };

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="export-dialog-title"
      onClose={onClose}
      className="folio-dialog"
    >
      <div className="flex min-h-0 flex-col">
        <WindowHeader
          id="export-dialog-title"
          title="Download PDF"
          onClose={onClose}
        />

        <div className="folio-window-body flex flex-col gap-5 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          <div className="flex flex-col gap-3">
            <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
              <span className="flex flex-col">
                <span className="text-sm font-medium">Bake in Annotations</span>
                <span className="text-xs text-[var(--text-muted)]">
                  {annotationCount === 0
                    ? 'No markings on this score yet'
                    : `${annotationCount} mark${annotationCount === 1 ? '' : 's'} on the pages`}
                </span>
              </span>
              <input
                type="checkbox"
                checked={includeAnnotations}
                onChange={(e) => setIncludeAnnotations(e.target.checked)}
                className="h-4 w-4"
              />
            </label>

            {hasCustomOrder && (
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
                <span className="flex flex-col">
                  <span className="text-sm font-medium">Apply Custom Flip Order</span>
                  <span className="text-xs text-[var(--text-muted)]">
                    Export {score.layout.flipOrder?.length} pages in repeat sequence
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={applyFlipOrder}
                  onChange={(e) => setApplyFlipOrder(e.target.checked)}
                  className="h-4 w-4"
                />
              </label>
            )}
          </div>

          {(gdriveConnected || dropboxConnected) && (
            <div className="flex flex-wrap gap-2">
              {gdriveConnected && (
                <button
                  type="button"
                  disabled={exporting || !pdfBytes}
                  onClick={() => handleCloudUpload('google-drive')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
                >
                  <CloudUpload className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Save to Google Drive
                </button>
              )}
              {dropboxConnected && (
                <button
                  type="button"
                  disabled={exporting || !pdfBytes}
                  onClick={() => handleCloudUpload('dropbox')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
                >
                  <CloudUpload className="h-3.5 w-3.5 text-[var(--accent)]" />
                  Save to Dropbox
                </button>
              )}
            </div>
          )}

          {status && (
            <div className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
              {status}
            </div>
          )}
          {error && (
            <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            {canNativeShare && (
              <button
                type="button"
                disabled={exporting || !pdfBytes}
                onClick={handleShare}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--bg-elevated)] px-4 py-2.5 text-xs font-semibold hover:opacity-85 disabled:opacity-40"
              >
                <Share2 className="h-3.5 w-3.5" />
                Share / Files
              </button>
            )}
            <button
              type="button"
              disabled={exporting || !pdfBytes}
              onClick={handleDownload}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'Compiling PDF…' : 'Download PDF'}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
};
