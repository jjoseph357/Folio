import React, { useEffect, useRef, useState } from 'react';
import type { ImportStatus } from '../services/duplicates';
import { FileUp, Library, Loader2, X } from 'lucide-react';
import {
  fetchImslpWork,
  type ImslpFileItem,
  type ImslpWorkSummary,
} from '../services/imslpClient';
import { SearchView } from './imslp/SearchView';
import { WorkView } from './imslp/WorkView';
import { ImportPreview } from './imslp/ImportPreview';
import {
  buildSamplePdf,
  imslpScoreMeta,
  pickPlayableEdition,
  type ImslpPlayRequest,
  type ImslpScoreMeta,
} from './imslp/preview';
import { lookupImslpFile, titleFromFileName, type ImslpFileLookup } from '../services/imslpFiles';

interface ImslpModalProps {
  open: boolean;
  /** Hidden (state kept) while a preview plays in the reader. */
  suspended?: boolean;
  /** Resolves 'skipped' when the user cancelled importing a PDF they already have. */
  onImportImslpPdf: (
    pdfBytes: Uint8Array,
    title: string,
    composer: string,
    meta?: ImslpScoreMeta,
  ) => Promise<ImportStatus>;
  /** Open a score in Folio's reader without importing it. */
  onPlay: (request: ImslpPlayRequest) => Promise<void>;
  onClose: () => void;
}

interface PendingImport {
  bytes: Uint8Array;
  fileName: string;
  edition: ImslpFileItem | null;
  /** The IMSLP work a file dropped with no work open came from, read from its name. */
  found: ImslpFileLookup | null;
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
export const ImslpModal: React.FC<ImslpModalProps> = ({
  open,
  suspended = false,
  onImportImslpPdf,
  onPlay,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [work, setWork] = useState<ImslpWorkSummary | null>(null);
  const [pickedEdition, setPickedEdition] = useState<ImslpFileItem | null>(null);
  const [pending, setPending] = useState<PendingImport | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<string | null>(null);
  const dragDepth = useRef(0);
  const visible = open && !suspended;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (visible && !dialog.open) {
      dialog.showModal();
    } else if (!visible && dialog.open) {
      dialog.close();
    }
  }, [visible]);

  // While this covers the screen the library's cards behind it aren't drawn (index.css), so
  // scrolling in here doesn't pay for hundreds of cards nobody can see. Back the moment it
  // closes, however it's closed.
  useEffect(() => {
    if (!visible) return;
    const root = document.documentElement;
    const dialog = dialogRef.current;
    const uncover = () => root.classList.remove('folio-covered');
    root.classList.add('folio-covered');
    dialog?.addEventListener('close', uncover);
    return () => {
      dialog?.removeEventListener('close', uncover);
      uncover();
    };
  }, [visible]);

  // A file waiting for review is dropped once the modal is really closed (e.g. after the
  // reader imported it), but kept while it's only hidden behind a preview.
  useEffect(() => {
    if (!open) setPending(null);
  }, [open]);

  const play = async (label: string, build: () => Promise<ImslpPlayRequest>) => {
    if (preparing) return;
    setPreparing(label);
    setFileError(null);
    try {
      await onPlay(await build());
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not open the preview');
    } finally {
      setPreparing(null);
    }
  };

  const playEditionSample = (edition: ImslpFileItem, title: string, composer: string) =>
    play('Preparing preview…', async () => {
      const sample = await buildSamplePdf(edition);
      return {
        bytes: sample.bytes,
        kind: 'sample',
        title,
        composer,
        edition,
        meta: imslpScoreMeta(work, edition),
        samplePages: sample.pages,
      };
    });

  const playWork = (w: ImslpWorkSummary) =>
    play('Preparing preview…', async () => {
      const detail = await fetchImslpWork(w.pageTitle);
      const edition = pickPlayableEdition(detail.files);
      if (!edition) throw new Error(`IMSLP has no page images for "${w.workTitle}".`);
      const sample = await buildSamplePdf(edition);
      return {
        bytes: sample.bytes,
        kind: 'sample',
        title: detail.work?.workTitle ?? w.workTitle,
        composer: detail.work?.composer ?? w.composer,
        edition,
        meta: imslpScoreMeta(detail.work ?? w, edition),
        samplePages: sample.pages,
      };
    });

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
    // No work open (dropped onto search): IMSLP's file name still says which work it is.
    const found = work ? null : await lookupImslpFile(file.name);
    setPending({ bytes, fileName: file.name, edition, found });
  };

  const handleImport = async (title: string, composer: string) => {
    if (!pending) return;
    const meta = pending.found?.meta ?? imslpScoreMeta(work, pending.edition);
    // Cancelled as a duplicate: stay on the import screen.
    if ((await onImportImslpPdf(pending.bytes, title, composer, meta)) === 'skipped') return;
    setPending(null);
    onClose();
  };

  const view: 'search' | 'work' | 'import' = pending ? 'import' : work ? 'work' : 'search';

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="imslp-dialog-title"
      onClose={() => {
        // Only a close the user asked for (Esc, backdrop, ✕) — not hiding for a preview.
        if (visibleRef.current) onClose();
      }}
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
      className="folio-dialog folio-dialog-unclipped !h-[min(92vh,940px)] !max-w-[min(96vw,1180px)]"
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
            onPlayWork={playWork}
          />
        </div>

        {work && (
          <div className={view === 'work' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
            <WorkView
              work={work}
              onBack={() => setWork(null)}
              onRequestImport={requestImport}
              onPlayEdition={(edition) =>
                playEditionSample(edition, work.workTitle, work.composer)
              }
            />
          </div>
        )}

        {pending && (
          <ImportPreview
            bytes={pending.bytes}
            fileName={pending.fileName}
            edition={pending.edition}
            defaultTitle={
              work?.workTitle ?? pending.found?.title ?? titleFromFileName(pending.fileName)
            }
            defaultComposer={work?.composer ?? pending.found?.composer ?? ''}
            onBack={() => setPending(null)}
            onChooseAnother={() => requestImport(pending.edition)}
            onImport={handleImport}
            onPlay={(title, composer) =>
              play('Opening in reader…', async () => ({
                bytes: pending.bytes,
                kind: 'full',
                title,
                composer,
                edition: pending.edition,
                meta: pending.found?.meta ?? imslpScoreMeta(work, pending.edition),
              }))
            }
          />
        )}

        {preparing && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 rounded-[17px] bg-[var(--bg-surface)]/80 backdrop-blur-sm">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
            <p className="text-xs font-semibold">{preparing}</p>
          </div>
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
