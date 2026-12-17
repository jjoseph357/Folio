import React, { useEffect, useRef, useState } from 'react';
import { FileUp, Library, X } from 'lucide-react';
import type { ImslpFileItem, ImslpWorkSummary } from '../services/imslpClient';
import { SearchView } from './imslp/SearchView';
import { WorkView } from './imslp/WorkView';
import { ImportPreview } from './imslp/ImportPreview';

interface ImslpModalProps {
  open: boolean;
  onImportImslpPdf: (pdfBytes: Uint8Array, title: string, composer: string) => Promise<void>;
  onClose: () => void;
}

interface PendingImport {
  bytes: Uint8Array;
  fileName: string;
  edition: ImslpFileItem | null;
}

function looksLikePdf(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

/**
 * IMSLP browser: search works (keyword / title / composer + instrument & period
 * filters, ranked by real downloads and ratings), compare editions by their first
 * page, then import a downloaded PDF after previewing every page.
 *
 * Views stay mounted while hidden so search results and scroll positions survive
 * moving between search → work → import preview.
 */
export const ImslpModal: React.FC<ImslpModalProps> = ({ open, onImportImslpPdf, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [work, setWork] = useState<ImslpWorkSummary | null>(null);
  const [pickedEdition, setPickedEdition] = useState<ImslpFileItem | null>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const dragDepth = useRef(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const requestImport = (edition: ImslpFileItem | null) => {
    setPickedEdition(edition);
    setFileError(null);
    fileInputRef.current?.click();
  };

  const acceptFile = async (file: File | undefined, edition: ImslpFileItem | null) => {
    if (!file) return;
    if (!looksLikePdf(file)) {
      setFileError(`"${file.name}" isn't a PDF.`);
      return;
    }
    setFileError(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    setPending({ bytes, fileName: file.name, edition });
  };

  const handleImport = async (title: string, composer: string) => {
    if (!pending) return;
    await onImportImslpPdf(pending.bytes, title, composer);
    setPending(null);
    onClose();
  };

  const view: 'search' | 'work' | 'import' = pending ? 'import' : work ? 'work' : 'search';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="imslp-dialog-title"
      onClose={onClose}
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        acceptFile(e.dataTransfer.files?.[0], pickedEdition);
      }}
      className="folio-dialog !h-[min(92vh,940px)] !max-w-[min(96vw,1180px)]"
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-5 pt-4 pb-3">
          <div className="flex items-center gap-2">
            <Library className="h-4 w-4 text-[var(--accent)]" />
            <h1 id="imslp-dialog-title" className="text-base font-semibold">
              IMSLP Public Domain Library
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {fileError && (
          <div className="mx-5 mb-2 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {fileError}
          </div>
        )}

        <div className={view === 'search' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <SearchView
            onOpenWork={(w) => {
              setPickedEdition(null);
              setWork(w);
            }}
          />
        </div>

        {work && (
          <div className={view === 'work' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <WorkView work={work} onBack={() => setWork(null)} onRequestImport={requestImport} />
          </div>
        )}

        {pending && (
          <ImportPreview
            bytes={pending.bytes}
            fileName={pending.fileName}
            edition={pending.edition}
            defaultTitle={work?.workTitle ?? pending.fileName.replace(/\.pdf$/i, '').replace(/_/g, ' ')}
            defaultComposer={work?.composer ?? ''}
            onBack={() => setPending(null)}
            onChooseAnother={() => requestImport(pending.edition)}
            onImport={handleImport}
          />
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            acceptFile(e.target.files?.[0], pickedEdition);
            e.target.value = '';
          }}
        />

        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-surface)]/92 text-center">
            <FileUp className="h-8 w-8 text-[var(--accent)]" />
            <p className="text-sm font-semibold">Drop the IMSLP PDF to preview it</p>
            <p className="text-xs text-[var(--text-muted)]">
              {work ? `It'll be labelled "${work.workTitle}"` : "You'll review every page before importing"}
            </p>
          </div>
        )}
      </div>
    </dialog>
  );
};
