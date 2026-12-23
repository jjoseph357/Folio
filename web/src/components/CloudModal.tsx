import React, { useEffect, useRef, useState } from 'react';
import type { ImportStatus } from '../services/duplicates';
import {
  Check,
  ChevronRight,
  Cloud,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import {
  connectCloudProvider,
  prepareCloudSignIn,
  disconnectCloud,
  downloadCloudFile,
  fetchCloudAccount,
  fetchDropboxThumbnails,
  getEffectiveClientId,
  getOAuthRedirectUri,
  getStoredAccount,
  hasEnvClientId,
  isCloudConnected,
  listCloudScores,
  uploadCloudPdf,
  type CloudAccount,
  type CloudFile,
  type CloudProvider,
} from '../services/cloudStorage';
import { getScorePdf } from '../storage/db';
import { librarySync } from '../services/sync/librarySync';
import { LibrarySyncCard, SyncPausedSwitch, useSyncPaused } from './LibrarySyncCard';
import { useScoreThumbnail } from '../hooks/useScoreThumbnail';
import { exportAnnotatedPdf } from '../wasm/engine';
import type { AppSettings, ScoreRecord } from '../types/score';

interface CloudModalProps {
  open: boolean;
  initialProvider?: CloudProvider;
  scores: ScoreRecord[];
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onImportCloudFile: (
    bytes: Uint8Array,
    name: string,
    isImage: boolean,
  ) => Promise<ImportStatus>;
  onQuickDropFiles: (files: FileList) => Promise<void>;
  onClose: () => void;
}

type ModalMode = 'import' | 'upload';

function safePdfFilename(score: ScoreRecord): string {
  const base = score.title
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return `${base || 'score'}.pdf`;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A score's saved first-page picture, read once it's shown. */
function ScorePicture({ score }: { score: ScoreRecord }) {
  const picture = useScoreThumbnail(score.id, score.thumbnailDataUrl);
  if (picture === undefined) return null;
  return picture ? (
    <img src={picture} alt={score.title} className="h-full w-full object-cover object-top" />
  ) : (
    <FileText className="h-4 w-4 text-[var(--accent)]" />
  );
}

export const CloudModal: React.FC<CloudModalProps> = ({
  open,
  initialProvider,
  scores,
  settings,
  onUpdateSettings,
  onImportCloudFile,
  onQuickDropFiles,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const authAbortRef = useRef<AbortController | null>(null);
  const syncPaused = useSyncPaused();
  const [provider, setProvider] = useState<CloudProvider>(initialProvider ?? 'google-drive');
  const [mode, setMode] = useState<ModalMode>('import');
  const [connected, setConnected] = useState(false);
  const [account, setAccount] = useState<CloudAccount | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const [query, setQuery] = useState('');
  const [folderStack, setFolderStack] = useState<Array<{ id: string; name: string }>>([]);
  const [files, setFiles] = useState<CloudFile[]>([]);
  const [dropboxThumbs, setDropboxThumbs] = useState<Record<string, string>>({});
  const [failedThumbs, setFailedThumbs] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  const [importingId, setImportingId] = useState<string | null>(null);
  const [importedIds, setImportedIds] = useState<Set<string>>(new Set());

  const [includeAnnotations, setIncludeAnnotations] = useState(true);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadedIds, setUploadedIds] = useState<Set<string>>(new Set());
  const [syncProgress, setSyncProgress] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const settingsKey =
    provider === 'google-drive' ? settings.googleClientId : settings.dropboxAppKey;
  const effectiveClientId = getEffectiveClientId(provider, settingsKey);
  const configuredViaEnv = hasEnvClientId(provider);
  const providerLabel = provider === 'google-drive' ? 'Google Drive' : 'Dropbox';

  useEffect(() => {
    if (initialProvider) setProvider(initialProvider);
  }, [initialProvider]);

  // Asks the server ahead of the tap whether a Google sign-in can last.
  useEffect(() => {
    if (open) prepareCloudSignIn(provider);
  }, [open, provider]);

  const cancelPendingSignIn = () => {
    authAbortRef.current?.abort();
    authAbortRef.current = null;
    setSigningIn(false);
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      cancelPendingSignIn();
      setError(null);
      setShowSetup(false);
      setSyncProgress(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      cancelPendingSignIn();
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      authAbortRef.current?.abort();
    };
  }, []);

  const currentFolderId = folderStack.length > 0 ? folderStack[folderStack.length - 1].id : undefined;

  const loadFiles = async (p: CloudProvider, q = '', folderId?: string) => {
    if (!isCloudConnected(p)) {
      setConnected(false);
      setAccount(null);
      setFiles([]);
      return;
    }
    setConnected(true);
    setAccount(getStoredAccount(p));
    fetchCloudAccount(p)
      .then((acc) => {
        if (acc) setAccount(acc);
      })
      .catch(() => undefined);

    setLoading(true);
    setError(null);
    setFailedThumbs(new Set());
    try {
      const list = await listCloudScores(p, q, folderId);
      setFiles(list);
      const nonFolderFiles = list.filter((f) => !f.isFolder);
      if (p === 'dropbox' && nonFolderFiles.length > 0) {
        fetchDropboxThumbnails(nonFolderFiles.map((f) => f.id))
          .then((map) => setDropboxThumbs((prev) => ({ ...prev, ...map })))
          .catch(() => undefined);
      }
    } catch (err) {
      if (!isCloudConnected(p)) {
        setConnected(false);
        setAccount(null);
      }
      setError(err instanceof Error ? err.message : 'Failed to list files');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      cancelPendingSignIn();
      setError(null);
      setQuery('');
      setFolderStack([]);
      setImportedIds(new Set());
      setUploadedIds(new Set());
      loadFiles(provider, '', undefined);
    }
  }, [open, provider]);

  const handleOpenFolder = (folder: CloudFile) => {
    const nextStack = [...folderStack, { id: folder.id, name: folder.name }];
    setFolderStack(nextStack);
    setQuery('');
    loadFiles(provider, '', folder.id);
  };

  const handleBreadcrumbClick = (index: number) => {
    // index === -1 goes back to Root ("My Drive" / "Dropbox")
    const nextStack = index < 0 ? [] : folderStack.slice(0, index + 1);
    const nextFolderId = nextStack.length > 0 ? nextStack[nextStack.length - 1].id : undefined;
    setFolderStack(nextStack);
    setQuery('');
    loadFiles(provider, '', nextFolderId);
  };

  const handleSignIn = async () => {
    setError(null);
    if (!effectiveClientId) {
      setShowSetup(true);
      return;
    }
    cancelPendingSignIn();
    const controller = new AbortController();
    authAbortRef.current = controller;
    setSigningIn(true);
    try {
      await connectCloudProvider(provider, effectiveClientId, {
        signal: controller.signal,
        timeoutMs: 90_000,
      });
      if (authAbortRef.current !== controller) return;
      setShowSetup(false);
      setFolderStack([]);
      // Library sync waiting on this sign-in carries on.
      librarySync.syncNow();
      await loadFiles(provider, query, undefined);
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') {
        // User cancelled or switched tabs — keep UI clean and ready to retry
      } else if (err instanceof Error && err.message === 'MISSING_CLIENT_ID') {
        setShowSetup(true);
      } else {
        setError(err instanceof Error ? err.message : 'Sign-in failed');
      }
    } finally {
      if (authAbortRef.current === controller) {
        authAbortRef.current = null;
        setSigningIn(false);
      }
    }
  };

  const handleDisconnect = () => {
    disconnectCloud(provider);
    setConnected(false);
    setAccount(null);
    setFiles([]);
    setFolderStack([]);
    setUploadedIds(new Set());
    setImportedIds(new Set());
  };

  const handleImport = async (file: CloudFile) => {
    setImportingId(file.id);
    setError(null);
    try {
      const bytes = await downloadCloudFile(provider, file.id);
      const isImage =
        file.mimeType.startsWith('image/') ||
        /\.(png|jpe?g|webp)$/i.test(file.name);
      const status = await onImportCloudFile(bytes, file.name, isImage);
      if (status === 'imported') setImportedIds((prev) => new Set(prev).add(file.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setImportingId(null);
    }
  };

  const buildUploadPayload = async (score: ScoreRecord): Promise<{ bytes: Uint8Array; filename: string }> => {
    const rawPdf = await getScorePdf(score.id);
    if (!rawPdf) throw new Error(`PDF missing for "${score.title}"`);
    const filename = safePdfFilename(score);
    const hasMarks =
      score.annotations.strokes.length + score.annotations.stickers.length > 0;
    if (!includeAnnotations || !hasMarks) {
      return { bytes: rawPdf, filename };
    }
    try {
      const baked = exportAnnotatedPdf(rawPdf, score.annotations, {
        includeAnnotations: true,
        customPageOrder: null,
      });
      return { bytes: baked, filename };
    } catch {
      // Fallback gracefully to original PDF if encrypted
      return { bytes: rawPdf, filename };
    }
  };

  const handleUploadScore = async (score: ScoreRecord) => {
    setUploadingId(score.id);
    setError(null);
    try {
      const { bytes, filename } = await buildUploadPayload(score);
      await uploadCloudPdf(provider, filename, bytes);
      setUploadedIds((prev) => new Set(prev).add(score.id));
      // Refresh cloud file list quietly so newly uploaded PDF appears on Import tab too
      listCloudScores(provider, query)
        .then(setFiles)
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingId(null);
    }
  };

  const handleSyncAllScores = async () => {
    if (scores.length === 0) return;
    setError(null);
    let uploaded = 0;
    for (let i = 0; i < scores.length; i++) {
      const score = scores[i];
      setSyncProgress(`Uploading ${i + 1} / ${scores.length}: ${score.title}…`);
      setUploadingId(score.id);
      try {
        const { bytes, filename } = await buildUploadPayload(score);
        await uploadCloudPdf(provider, filename, bytes);
        setUploadedIds((prev) => new Set(prev).add(score.id));
        uploaded++;
      } catch (err) {
        setError(
          `Stopped on "${score.title}": ${err instanceof Error ? err.message : 'Upload failed'}`,
        );
        break;
      }
    }
    setUploadingId(null);
    setSyncProgress(
      uploaded > 0
        ? `Uploaded ${uploaded} score${uploaded === 1 ? '' : 's'} to ${providerLabel} → /Folio Sheet Music`
        : null,
    );
    listCloudScores(provider, query)
      .then(setFiles)
      .catch(() => undefined);
  };

  const redirectUri = getOAuthRedirectUri();

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="cloud-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(95vw,760px)]"
    >
      <div className="flex min-h-0 flex-col">
        {/* Header */}
        <WindowHeader
          id="cloud-dialog-title"
          title="Google Drive & Dropbox"
          icon={<Cloud className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />}
          onClose={onClose}
        >
          <button
            type="button"
            onClick={() => setShowSetup((v) => !v)}
            title="Self-host OAuth setup"
            aria-label="Self-host OAuth setup"
            aria-pressed={showSetup}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full pointer-coarse:h-11 pointer-coarse:w-11 ${
              showSetup
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Settings className="h-4 w-4" aria-hidden />
          </button>
        </WindowHeader>

        <div className="folio-window-body flex flex-col gap-4 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          {/* Provider Switcher */}
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['google-drive', 'Google Drive'],
                ['dropbox', 'Dropbox'],
              ] as const
            ).map(([id, label]) => {
              const isConn = isCloudConnected(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setProvider(id);
                    setQuery('');
                    setError(null);
                    setSyncProgress(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-xs font-semibold transition-colors ${
                    provider === id
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                  }`}
                >
                  <span>{label}</span>
                  {isConn && (
                    <span
                      className={`h-2 w-2 rounded-full ${
                        provider === id ? 'bg-white' : 'bg-emerald-500'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* Clean Account Sign-In Card (when disconnected) */}
          {!connected && (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent)]/15 text-[var(--accent)]">
                <Cloud className="h-6 w-6" />
              </div>
              <div className="max-w-sm">
                <h2 className="text-sm font-semibold">Sign in to {providerLabel}</h2>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Import PDFs &amp; sheet music images from your {providerLabel}, keep your
                  library in sync between devices, or upload marked-up copies into{' '}
                  <span className="font-medium text-[var(--text-primary)]">
                    /Folio Sheet Music
                  </span>
                  .
                </p>
              </div>

              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={handleSignIn}
                  className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs hover:opacity-90 active:scale-95 disabled:opacity-60"
                >
                  {signingIn ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <LogIn className="h-4 w-4" />
                  )}
                  <span>
                    {signingIn ? `Waiting for ${providerLabel}…` : `Sign in with ${providerLabel}`}
                  </span>
                </button>

                {signingIn && (
                  <button
                    type="button"
                    onClick={cancelPendingSignIn}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Cancel</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => filePickerRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-xs font-medium hover:bg-[var(--bg-elevated)]"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>Pick from Device / iPad Files</span>
                </button>
                <input
                  ref={filePickerRef}
                  type="file"
                  multiple
                  accept=".pdf,image/*,.folio,.foliolib,.folio-backup"
                  className="hidden"
                  onChange={async (e) => {
                    if (e.target.files && e.target.files.length > 0) {
                      await onQuickDropFiles(e.target.files);
                      e.target.value = '';
                      onClose();
                    }
                  }}
                />
              </div>

              <p className="text-[11px] text-[var(--text-muted)]">
                Tip: On iPad, &ldquo;Pick from Device / iPad Files&rdquo; also opens your
                installed Google Drive, Dropbox &amp; iCloud apps immediately.
              </p>
            </div>
          )}

          {/* Tucked-away Self-Host OAuth Setup (only opens if user clicks Sign In before configuring an app key, or taps the gear icon) */}
          {showSetup && (
            <div className="flex flex-col gap-3 rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-canvas)] p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold">
                    One-time {providerLabel} App Connection (Self-Hosted)
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    {configuredViaEnv
                      ? 'Configured via environment variable. You can override it below if needed.'
                      : `Google & Dropbox require a free OAuth App ID once per hosted app. Add it once below (or in web/.env.local) and sign-in becomes 1-click for everyone.`}
                  </p>
                </div>
                <a
                  href={
                    provider === 'google-drive'
                      ? 'https://console.cloud.google.com/apis/credentials'
                      : 'https://www.dropbox.com/developers/apps'
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:opacity-85"
                >
                  <span>Open Console</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              <label className="flex flex-col gap-1 text-xs font-medium text-[var(--text-muted)]">
                {provider === 'google-drive'
                  ? 'Google OAuth 2.0 Client ID'
                  : 'Dropbox App Key'}
                <input
                  type="text"
                  value={settingsKey}
                  onChange={(e) =>
                    onUpdateSettings(
                      provider === 'google-drive'
                        ? { ...settings, googleClientId: e.target.value }
                        : { ...settings, dropboxAppKey: e.target.value },
                    )
                  }
                  placeholder={
                    provider === 'google-drive'
                      ? 'xxxx.apps.googleusercontent.com'
                      : 'your-dropbox-app-key'
                  }
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>

              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span className="truncate">
                  Authorized Redirect URI:{' '}
                  <code className="text-[var(--text-primary)]">{redirectUri}</code>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(redirectUri).catch(() => undefined);
                    setCopiedUri(true);
                    window.setTimeout(() => setCopiedUri(false), 1600);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                >
                  {copiedUri ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedUri ? 'Copied' : 'Copy'}
                </button>
              </div>

              {effectiveClientId && !connected && (
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="self-start rounded-xl bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-fg)]"
                >
                  Continue to {providerLabel} Sign-In
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {error}
            </div>
          )}

          {syncProgress && (
            <div className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-500">
              {syncProgress}
            </div>
          )}

          {!connected && syncPaused && (
            <SyncPausedSwitch
              hidden={settings.hideSyncPaused}
              onHidden={(hideSyncPaused) => onUpdateSettings({ ...settings, hideSyncPaused })}
            />
          )}

          {/* Signed-in 2-Way Import + Upload / Sync Workspace */}
          {connected && (
            <>
              {/* Connected Account Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">
                      {account?.name ?? `Signed in to ${providerLabel}`}
                    </p>
                    {account?.email && account.email !== account.name && (
                      <p className="truncate text-[10px] text-[var(--text-muted)]">
                        {account.email}
                      </p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-red-500"
                >
                  <LogOut className="h-3 w-3" />
                  Sign out
                </button>
              </div>

              <LibrarySyncCard
                provider={provider}
                pausedHidden={settings.hideSyncPaused}
                onPausedHidden={(hideSyncPaused) => onUpdateSettings({ ...settings, hideSyncPaused })}
              />

              {/* Import vs Upload Tabs */}
              <div className="inline-flex self-start rounded-full bg-[var(--bg-canvas)] p-0.5 ring-1 ring-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setMode('import')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${
                    mode === 'import'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Import from {providerLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('upload')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-semibold transition-colors ${
                    mode === 'upload'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  <span>Upload Copies ({scores.length})</span>
                </button>
              </div>

              {mode === 'import' ? (
                <>
                  <div className="flex items-center gap-2">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        loadFiles(provider, query, currentFolderId);
                      }}
                      className="relative flex-1"
                    >
                      <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                      <input
                        type="search"
                        value={query}
                        onChange={(e) => {
                          const val = e.target.value;
                          setQuery(val);
                          if (val === '') loadFiles(provider, '', currentFolderId);
                        }}
                        placeholder={`Search all folders in ${providerLabel}…`}
                        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-3 pl-9 text-xs outline-none focus:border-[var(--accent)]"
                      />
                    </form>
                    <button
                      type="button"
                      onClick={() => loadFiles(provider, query, currentFolderId)}
                      title="Refresh folder"
                      aria-label="Refresh folder"
                      className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--bg-elevated)] hover:opacity-85"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>

                  {/* Folder Breadcrumb Trail */}
                  {!query.trim() && (
                    <nav
                      aria-label="Folder path"
                      className="folio-no-scrollbar flex items-center gap-1 overflow-x-auto text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => handleBreadcrumbClick(-1)}
                        className={`shrink-0 rounded-lg px-2 py-1 font-semibold transition-colors ${
                          folderStack.length === 0
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {provider === 'google-drive' ? 'My Drive' : 'Dropbox'}
                      </button>
                      {folderStack.map((seg, idx) => {
                        const isLast = idx === folderStack.length - 1;
                        return (
                          <React.Fragment key={seg.id}>
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                            <button
                              type="button"
                              onClick={() => handleBreadcrumbClick(idx)}
                              className={`max-w-[180px] shrink-0 truncate rounded-lg px-2 py-1 font-semibold transition-colors ${
                                isLast
                                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {seg.name}
                            </button>
                          </React.Fragment>
                        );
                      })}
                    </nav>
                  )}

                  <div className="min-h-[240px] flex-1 !shrink overflow-y-auto pr-0.5">
                    {loading ? (
                      <div className="flex items-center justify-center py-12 text-xs text-[var(--text-muted)]">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading files…
                      </div>
                    ) : files.length === 0 ? (
                      <p className="py-12 text-center text-xs text-[var(--text-muted)]">
                        {query.trim()
                          ? `No matching PDFs, images, or folders in ${providerLabel}.`
                          : 'This folder has no PDFs, sheet images, or subfolders.'}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-4">
                        {/* Folders Section */}
                        {files.some((f) => f.isFolder) && (
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            {files
                              .filter((f) => f.isFolder)
                              .map((folder) => (
                                <button
                                  key={folder.id}
                                  type="button"
                                  onClick={() => handleOpenFolder(folder)}
                                  title={`Open folder "${folder.name}"`}
                                  className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-left transition-colors hover:border-[var(--accent)]/60 hover:bg-[var(--bg-elevated)] active:scale-[0.98]"
                                >
                                  <Folder className="h-4 w-4 shrink-0 fill-[var(--accent)]/20 text-[var(--accent)]" />
                                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--text-primary)]">
                                    {folder.name}
                                  </span>
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                                </button>
                              ))}
                          </div>
                        )}

                        {/* PDF & Image Thumbnail Cards Grid */}
                        {files.some((f) => !f.isFolder) && (
                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                            {files
                              .filter((f) => !f.isFolder)
                              .map((f) => {
                                const busy = importingId === f.id;
                                const done = importedIds.has(f.id);
                                const isImg = f.mimeType.startsWith('image/');
                                const thumbSrc =
                                  !failedThumbs.has(f.id)
                                    ? f.thumbnailUrl || dropboxThumbs[f.id]
                                    : undefined;
                                const sizeText = formatFileSize(f.sizeBytes);
                                return (
                                  <div
                                    key={f.id}
                                    className="flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] transition-colors hover:border-[var(--accent)]/50"
                                  >
                                    {/* File Page 1 / Image Thumbnail */}
                                    <div className="relative aspect-[3/4] w-full overflow-hidden bg-[#f7f5ef] dark:bg-[#14161b]">
                                      {thumbSrc ? (
                                        <img
                                          src={thumbSrc}
                                          alt={f.name}
                                          loading="lazy"
                                          referrerPolicy="no-referrer"
                                          onError={() =>
                                            setFailedThumbs((prev) => new Set(prev).add(f.id))
                                          }
                                          className="h-full w-full object-cover object-top"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--text-muted)]">
                                          {isImg ? (
                                            <ImageIcon className="h-7 w-7 text-[var(--accent)] opacity-75" />
                                          ) : (
                                            <FileText className="h-7 w-7 text-[var(--accent)] opacity-75" />
                                          )}
                                          <span className="text-[10px] font-medium uppercase tracking-wide opacity-65">
                                            {isImg ? 'Image' : 'PDF'}
                                          </span>
                                        </div>
                                      )}
                                      {sizeText && (
                                        <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                          {sizeText}
                                        </span>
                                      )}
                                    </div>

                                    {/* File Name & Import Button */}
                                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                                      <p
                                        title={f.name}
                                        className="line-clamp-2 text-xs font-medium leading-snug text-[var(--text-primary)]"
                                      >
                                        {f.name}
                                      </p>
                                      <button
                                        type="button"
                                        disabled={Boolean(importingId)}
                                        onClick={() => handleImport(f)}
                                        className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 ${
                                          done
                                            ? 'bg-emerald-600 text-white'
                                            : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                                        }`}
                                      >
                                        {busy ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : done ? (
                                          <Check className="h-3.5 w-3.5" />
                                        ) : (
                                          <Download className="h-3.5 w-3.5" />
                                        )}
                                        {done ? 'Imported' : 'Import'}
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
                      <input
                        type="checkbox"
                        checked={includeAnnotations}
                        onChange={(e) => setIncludeAnnotations(e.target.checked)}
                        className="h-3.5 w-3.5"
                      />
                      <span>Include baked-in annotations</span>
                    </label>
                    <button
                      type="button"
                      disabled={Boolean(uploadingId) || scores.length === 0}
                      onClick={handleSyncAllScores}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 active:scale-95 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${uploadingId ? 'animate-spin' : ''}`}
                      />
                      <span>Upload All ({scores.length})</span>
                    </button>
                  </div>

                  <div className="flex min-h-[210px] flex-1 !shrink flex-col gap-1.5 overflow-y-auto">
                    {scores.length === 0 ? (
                      <p className="py-10 text-center text-xs text-[var(--text-muted)]">
                        Your library is empty — import a score first to upload it.
                      </p>
                    ) : (
                      scores.map((s) => {
                        const busy = uploadingId === s.id;
                        const done = uploadedIds.has(s.id);
                        const markCount =
                          s.annotations.strokes.length + s.annotations.stickers.length;
                        return (
                          <div
                            key={s.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="flex h-11 w-8 shrink-0 items-center justify-center overflow-hidden rounded border border-[var(--border-subtle)] bg-[#fcfbf7]">
                                <ScorePicture score={s} />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold">{s.title}</p>
                                <p className="truncate text-[11px] text-[var(--text-muted)]">
                                  {[
                                    s.composer,
                                    `${s.pageCount}p`,
                                    markCount > 0 ? `${markCount} marks` : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={Boolean(uploadingId)}
                              onClick={() => handleUploadScore(s)}
                              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 ${
                                done
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]'
                              }`}
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : done ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <CloudUpload className="h-3.5 w-3.5" />
                              )}
                              {done ? 'Uploaded' : 'Upload'}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
};
