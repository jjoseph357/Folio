import { RefreshCw } from 'lucide-react';
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { takeInviteFromUrl } from './utils/friendInvite';
import { applyUpdate, dismissUpdate, holdUpdates, setUpdateIdleCheck, useUpdateReady } from './services/appUpdate';
import {
  onlineFriendsCount,
  setFriendsList,
  useOnlineFriendsCount,
  WithFriends,
} from './services/friendsStore';
import {
  deletePlaylist,
  deleteScore,
  getScorePdf,
  picturesClearedAt,
  listPlaylists,
  listScores,
  loadSettings,
  savePlaylist,
  saveScoreWithPdf,
  saveSettings,
  updateScoreMeta,
} from './storage/db';
import { getUserTagLibrary, rememberUserTags, removeSavedTag } from './storage/tagLibrary';
import { ensureFolioEngine } from './wasm/engine';
import { imagesToPdf } from './services/imagePdf';
import { importProblem } from './services/importProblem';
import { libraryScroller } from './services/libraryScroll';
import {
  describeLibraryImport,
  hasLibraryBackupMagic,
  importFullLibrary,
  isLibraryBackupFile,
} from './services/libraryBackup';
import { inspectAndThumbnailPdf } from './engine/pdfRenderer';
import {
  evictScoreEngine,
  prepareOpeningPages,
  seedScoreBytes,
  warmScore,
} from './engine/enginePool';
import { cardsAround, cardsNearScreen, likelyToOpenNext, type CardOnPage } from './engine/savingOrder';
import { deleteScorePassageTemplates } from './services/handsFree';
import {
  consumePendingReopenProvider,
  handleOAuthCallbackIfPresent,
  type CloudProvider,
} from './services/cloudStorage';
import {
  announceTabClosed,
  decodeFolioBundle,
  dismissSharedScore,
  downloadPackage,
  fetchFriendsAndInbox,
  onScreenAgain,
  fetchSharedScore,
  getLocalIdentity,
  loadFriendNotes,
  migrateFriendNotes,
  openSocialWebSocket,
  syncProfile,
  updateLivePresence,
  type LocalIdentity,
  type SharedScoreMeta,
} from './services/socialClient';
import type {
  AppSettings,
  PlaylistRecord,
  ScoreRecord,
} from './types/score';
import { LibraryView } from './components/LibraryView';
import { LibraryCoveredContext } from './components/libraryCover';
import { keepUnchangedScores } from './utils/keepUnchanged';
import { ReaderView } from './components/ReaderView';
import { ImportDialog, type BatchImportResult } from './components/ImportDialog';
import { ExportDialog } from './components/ExportDialog';
import { ScoreInfoModal } from './components/ScoreInfoModal';
import { ImslpModal } from './components/ImslpModal';
import {
  lookupImslpFile,
  parseImslpFileName,
  stripImslpPrefix,
  titleFromFileName,
} from './services/imslpFiles';
import { PreviewBar } from './components/imslp/PreviewBar';
import type { ImslpPlayRequest, ImslpScoreMeta } from './components/imslp/preview';
import { CloudModal } from './components/CloudModal';
import { FloatingPill } from './components/FloatingPill';
import { LibrarySyncPill } from './components/LibrarySyncCard';
import { useStartLibrarySync } from './hooks/useLibrarySync';
import { SocialModal } from './components/SocialModal';
import { ShareModal } from './components/ShareModal';
import { ConfirmDeleteDialog } from './components/ConfirmDeleteDialog';
import { ThemePickerModal } from './components/ThemePickerModal';
import { OpenedOnce } from './components/OpenedOnce';
import { LibraryBackupModal } from './components/LibraryBackupModal';
import { BulkShareDialog } from './components/BulkShareDialog';
import { buildZip } from './utils/zip';
import { safeFileName, triggerDownload } from './utils/shareSupport';
import { formatBackupBytes } from './services/libraryBackup';
import {
  applyThemeToDocument,
  isValidThemeId,
  type ThemeId,
} from './themes/themes';
import { applySceneToDocument } from './themes/themeScene';
import { safeUuid } from './utils/uuid';
import {
  forgetStartPictures,
  handOverStartPicture,
  librarySignature,
  saveStartPicture,
  saveStartPictureSoon,
  takeEarlyTap,
} from './services/startPicture';
import { checkInWhileUsed, type CheckIns } from './services/checkIn';
import {
  clearDrop,
  dropBoxInUse,
  fetchDropFile,
  fetchDrops,
  getDropKey,
  isPdf,
  noteDropBoxUse,
} from './services/dropBox';
import {
  findSamePdf,
  fingerprintPdf,
  hasMarks,
  uniqueTitle,
  type ImportStatus,
} from './services/duplicates';
import { cleanDetails } from './services/scoreDetails';
import { cleanRecordings } from './services/youtube';
import {
  DuplicateDialog,
  type DuplicateAsk,
  type DuplicateChoice,
} from './components/DuplicateDialog';

/**
 * The library stays built and laid out while a score is open over it, only not drawn, so going
 * back draws it once instead of building it all again. While covered (`frozen`) it ignores new
 * props, so nothing in it runs while you read; it catches up once, on the way back.
 */
const KeptLibrary = memo(
  function KeptLibrary({
    frozen: _frozen,
    ...props
  }: React.ComponentProps<typeof LibraryView> & { frozen: boolean }) {
    return <LibraryView {...props} />;
  },
  (_prev, next) => next.frozen,
);

/** Windows open over the page (modal dialogs), in page order. */
function openModalDialogs(): HTMLDialogElement[] {
  try {
    return [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')];
  } catch {
    return [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')];
  }
}

interface ScoreRecordMeta {
  title: string;
  composer?: string;
  arranger?: string;
  artist?: string;
  instrumentation?: string;
  details?: ScoreRecord['details'];
  tags?: string[];
  layout?: ScoreRecord['layout'];
  annotations?: ScoreRecord['annotations'];
  jumpMarkers?: ScoreRecord['jumpMarkers'];
  recordings?: ScoreRecord['recordings'];
  sourceKind: ScoreRecord['sourceKind'];
}

/**
 * Parses the PDF, pre-caches pages 1–2 to disk so the first open is ~5ms, and builds a
 * score record. Nothing is saved: callers decide whether it goes into the library.
 */
async function buildScoreRecord(pdfBytes: Uint8Array, meta: ScoreRecordMeta): Promise<ScoreRecord> {
  const scoreId = safeUuid();
  const [{ pageCount, thumbnailDataUrl }, pdfHash] = await Promise.all([
    inspectAndThumbnailPdf(pdfBytes, 440, scoreId),
    fingerprintPdf(pdfBytes),
  ]);
  const now = Date.now();
  return {
    id: scoreId,
    title: meta.title || 'Untitled Score',
    composer: meta.composer ?? '',
    arranger: meta.arranger ?? '',
    artist: meta.artist ?? '',
    instrumentation: meta.instrumentation ?? '',
    details: cleanDetails(meta.details),
    tags: meta.tags ?? [],
    favorite: false,
    playlistIds: [],
    pageCount,
    addedAt: now,
    lastOpenedAt: now,
    lastCursor: 0,
    thumbnailDataUrl,
    layout: meta.layout ?? {
      pagesPerView: window.innerWidth >= 900 ? 2 : 1,
      flipStep: 1,
      orientation: 'horizontal',
      flipOrder: null,
    },
    annotations: meta.annotations ?? { strokes: [], stickers: [] },
    jumpMarkers: meta.jumpMarkers ?? [],
    recordings: cleanRecordings(meta.recordings),
    annotationsVisible: true,
    practiceLog: [],
    sourceKind: meta.sourceKind,
    pdfHash,
  };
}

/** An IMSLP score open in the reader that isn't in the library (yet). */
interface ImslpPreviewSession {
  score: ScoreRecord;
  bytes: Uint8Array;
  kind: ImslpPlayRequest['kind'];
  edition: ImslpPlayRequest['edition'];
  samplePages?: number;
}

/** Drops everything the reader cached for a preview that wasn't imported. */
function discardPreviewCaches(scoreId: string): void {
  evictScoreEngine(scoreId);
  deleteScorePassageTemplates(scoreId);
  // No library rows exist for this id; this clears its rendered-page and thumbnail caches.
  deleteScore(scoreId).catch(() => undefined);
}

// The music engine and the library, asked for as soon as this file runs rather than once the
// interface is up: they load side by side with it.
const boot = Promise.all([ensureFolioEngine(), listScores(), listPlaylists()]);
boot.catch(() => undefined);

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [scores, setScores] = useState<ScoreRecord[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistRecord[]>([]);
  const playlistsRef = useRef(playlists);
  playlistsRef.current = playlists;
  const [tagVersion, setTagVersion] = useState(0);
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  const availableTags = useMemo(
    () => getUserTagLibrary(scores),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scores, tagVersion],
  );
  const bumpTags = useCallback(() => setTagVersion((v) => v + 1), []);
  const [activeScoreId, setActiveScoreId] = useState<string | null>(null);
  // A new version of Folio is only loaded by itself when no score is open (see appUpdate.ts).
  const updateReady = useUpdateReady();
  useEffect(() => {
    setUpdateIdleCheck(() => activeScoreId === null);
  }, [activeScoreId]);

  // Modals
  const [importOpen, setImportOpen] = useState(false);
  const [imslpOpen, setImslpOpen] = useState(false);
  const [imslpPreview, setImslpPreview] = useState<ImslpPreviewSession | null>(null);
  const [previewImporting, setPreviewImporting] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [cloudInitialProvider, setCloudInitialProvider] = useState<CloudProvider>('google-drive');
  // Opened from a friend's invite link: the Friends window opens and asks to add them.
  const [pendingInvite, setPendingInvite] = useState<string | null>(() => takeInviteFromUrl());
  const [socialOpen, setSocialOpen] = useState(() => pendingInvite !== null);
  // Read by the friends check, which runs outside React.
  const socialOpenRef = useRef(false);
  const checkInsRef = useRef<CheckIns | null>(null);
  const checkDropsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    socialOpenRef.current = socialOpen;
    checkInsRef.current?.again(); // sooner while the Friends window is open
  }, [socialOpen]);
  const [backupOpen, setBackupOpen] = useState(false);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [editingInfoScore, setEditingInfoScore] = useState<ScoreRecord | null>(null);
  const [libraryExport, setLibraryExport] = useState<{
    score: ScoreRecord;
    bytes: Uint8Array;
  } | null>(null);
  const [sharingTarget, setSharingTarget] = useState<{
    score: ScoreRecord;
    bytes: Uint8Array;
  } | null>(null);
  const [pendingDeleteScores, setPendingDeleteScores] = useState<ScoreRecord[]>([]);

  // Social / Live Presence
  const [serverOnline, setServerOnline] = useState(false);
  const [identity, setIdentity] = useState<LocalIdentity>(() => getLocalIdentity());
  const onlineFriends = useOnlineFriendsCount();
  const [inbox, setInbox] = useState<SharedScoreMeta[]>([]);
  const [incomingBanners, setIncomingBanners] = useState<SharedScoreMeta[]>([]);
  const [addingBannerId, setAddingBannerId] = useState<string | null>(null);
  const [bannerProgress, setBannerProgress] = useState<string | null>(null);
  // Several scores being shared; kept after closing so a send to a friend can finish.
  const [bulkShare, setBulkShare] = useState<{ scores: ScoreRecord[]; wholeLibrary: boolean } | null>(null);
  const [bulkShareOpen, setBulkShareOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [theme, setTheme] = useState<ThemeId>(() => {
    try {
      const saved = localStorage.getItem('folio-theme');
      return isValidThemeId(saved) ? saved : 'oled';
    } catch {
      return 'oled';
    }
  });

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3600);
  }, []);

  // Before the first paint: the start screen is in your colours too.
  useLayoutEffect(() => {
    applyThemeToDocument(theme, settings.markColors);
  }, [theme, settings.markColors]);
  useLayoutEffect(() => {
    applySceneToDocument(theme);
    try {
      localStorage.setItem('folio-theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const handleUpdateSettings = useCallback((next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  const refreshSocial = useCallback(async (uid?: string) => {
    const targetId = uid ?? identity.userId;
    try {
      const data = await fetchFriendsAndInbox(targetId);
      if (!data) return; // nothing new
      if (data.friends.some((f) => f.userId.startsWith('p_'))) await migrateFriendNotes();
      setFriendsList(data.friends);
      setInbox(data.inbox);
    } catch {
      // Ignore if server offline
    }
  }, [identity.userId]);

  // Boot Rust WASM engine + IndexedDB library + OAuth callback check
  useEffect(() => {
    const oauthReturned = handleOAuthCallbackIfPresent();
    const pendingCloud = oauthReturned ?? consumePendingReopenProvider();
    if (pendingCloud) {
      setCloudInitialProvider(pendingCloud);
      setCloudOpen(true);
    }
    let cancelled = false;
    (async () => {
      try {
        const [, existingScores, existingPlaylists] = await boot;

        if (!cancelled) {
          setScores(existingScores);
          setPlaylists(existingPlaylists);
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Connect to Folio backend (local Rust server WebSocket OR Cloudflare Worker edge polling)
  useEffect(() => {
    let ws: WebSocket | null = null;
    let checkIns: CheckIns | null = null;
    let cancelled = false;
    let closeTab: (() => void) | null = null;
    let reopenTab: ((e: PageTransitionEvent) => void) | null = null;
    let onVisible: (() => void) | null = null;
    const seenShareIds = new Set<string>();
    let initializedInbox = false;
    let lastInboxJson = '';

    const pollSocial = async (uid: string): Promise<boolean> => {
      try {
        const res = await fetchFriendsAndInbox(uid);
        if (cancelled || !res) return true;
        // Most checks find nothing new: leave the app alone then, so nothing redraws. Friends
        // live in their own store, so a friend's page turns never redraw the open score.
        if (res.friends.some((f) => f.userId.startsWith('p_'))) await migrateFriendNotes();
        setFriendsList(res.friends);
        const inboxJson = JSON.stringify(res.inbox);
        if (inboxJson !== lastInboxJson) {
          lastInboxJson = inboxJson;
          setInbox(res.inbox);
        }
        if (!initializedInbox) {
          for (const item of res.inbox) seenShareIds.add(item.id);
          initializedInbox = true;
        } else {
          for (const item of res.inbox) {
            if (!seenShareIds.has(item.id)) {
              seenShareIds.add(item.id);
              if (item.fromUserId !== uid) {
                setIncomingBanners((prev) =>
                  prev.some((b) => b.id === item.id) ? prev : [...prev, item],
                );
              }
            }
          }
        }
        return true;
      } catch {
        // Ignore transient network hiccups
        return false;
      }
    };

    (async () => {
      // The user id is kept on this device, so the profile and the friends list are asked for
      // together: friends show after one round trip instead of three.
      const [profile, polled] = await Promise.allSettled([
        syncProfile(identity),
        pollSocial(identity.userId),
      ]);
      if (cancelled) return;
      if (profile.status === 'fulfilled' || (polled.status === 'fulfilled' && polled.value)) {
        setServerOnline(true);
      }
      try {
        if (profile.status === 'rejected') throw profile.reason;
        const synced = profile.value;
        if (!cancelled) {
          setIdentity(synced);
          if (synced.userId !== identity.userId) await pollSocial(synced.userId);
          ws = openSocialWebSocket(synced.userId, (event) => {
            refreshSocial(synced.userId).catch(() => undefined);
            if (event.type === 'shareReceived' && event.share && typeof event.share === 'object') {
              const targetId = (event.toUserId ?? event.to_user_id) as string | null | undefined;
              const incoming = event.share as SharedScoreMeta;
              seenShareIds.add(incoming.id);
              if (targetId === synced.userId && incoming.fromUserId !== synced.userId) {
                setIncomingBanners((prev) =>
                  prev.some((b) => b.id === incoming.id) ? prev : [...prev, incoming],
                );
              }
            }
          });
          // With the Cloudflare Worker (no WebSocket) Folio checks in now and then while it's
          // in use: often while the Friends window is open, less when no friend is online
          // (nothing can arrive then but a new friend's first share), and straight away on
          // coming back to the app. The share sheet's drop box, if it's used, is looked at in
          // the same moment, so the radio wakes once for both. Never while hidden, or left
          // alone for a while (services/checkIn.ts).
          checkIns = checkInWhileUsed(
            () => {
              if (!ws) pollSocial(synced.userId).catch(() => undefined);
              if (dropBoxInUse()) checkDropsRef.current?.();
            },
            () => {
              if (ws) return dropBoxInUse() ? 60_000 : null;
              return socialOpenRef.current ? 8_000 : onlineFriendsCount() > 0 ? 30_000 : 60_000;
            },
          );
          checkInsRef.current = checkIns;
          // Only copies on screen count as open for friends: a hidden one says so at once (on
          // iPad, going to the background is often the last thing a page gets to do), and
          // checks in again on coming back.
          onVisible = () => {
            if (document.hidden) {
              announceTabClosed(synced.userId);
              return;
            }
            onScreenAgain(synced.userId);
            pollSocial(synced.userId).catch(() => undefined);
          };
          document.addEventListener('visibilitychange', onVisible);
          closeTab = () => announceTabClosed(synced.userId);
          window.addEventListener('pagehide', closeTab);
          // Back from the browser's page cache: say so straight away.
          reopenTab = (e: PageTransitionEvent) => {
            if (e.persisted) pollSocial(synced.userId).catch(() => undefined);
          };
          window.addEventListener('pageshow', reopenTab);
        }
      } catch {
        // Ignore if server restarts
      }
    })();
    return () => {
      cancelled = true;
      ws?.close();
      checkIns?.stop();
      checkInsRef.current = null;
      if (onVisible) document.removeEventListener('visibilitychange', onVisible);
      if (closeTab) window.removeEventListener('pagehide', closeTab);
      if (reopenTab) window.removeEventListener('pageshow', reopenTab);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshLibrary = useCallback(async () => {
    const [updatedScores, updatedPlaylists] = await Promise.all([
      listScores(),
      listPlaylists(),
    ]);
    // Scores that didn't change keep their object, so their cards don't draw again.
    setScores((prev) => keepUnchangedScores(prev, updatedScores));
    setPlaylists(updatedPlaylists);
  }, []);

  const refreshAfterSync = useCallback(() => {
    // Tag names live outside the scores, so they may have changed alone.
    bumpTags();
    return refreshLibrary();
  }, [bumpTags, refreshLibrary]);
  useStartLibrarySync(ready, refreshAfterSync);

  // Background idle pre-warming of the top 2 most-recent scores' EXACT last-viewed pages
  useEffect(() => {
    if (!ready || activeScoreId !== null || scores.length === 0) return;
    const topRecent = [...scores]
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, 2);

    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      topRecent.forEach((s, idx) => {
        // Hydrate & render the #1 most recent score's landing spread immediately;
        // hydrate #2 from disk cache so it's warm without extra CPU work.
        warmScore(s, idx === 0);
      });
    };

    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(run, { timeout: 500 });
      return () => {
        cancelled = true;
        cancelIdleCallback(id);
      };
    }
    const t = window.setTimeout(run, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [ready, activeScoreId, scores]);

  // Scores most likely to be opened next that have no opening pages saved (they came by
  // sync or a backup) get them drawn once, in the background, so their first open is
  // instant too. Most likely means: the cards on screen, then the next screenful down, then
  // the scores opened or added most recently. It starts a few seconds after the library
  // settles, or as soon as you type in the search box, so a score you search for is ready
  // by the time you tap it. Scrolling, cards changing (a search, a sort, a filter, new
  // scores) or coming back to the app looks again; a score whose card has gone is dropped
  // for the ones that came.
  const scoresRef = useRef(scores);
  scoresRef.current = scores;
  useEffect(() => {
    if (!ready || activeScoreId !== null) return;
    const cards = (): CardOnPage[] =>
      cardsAround(document.querySelectorAll<HTMLElement>('.folio-library article[data-score-id]'), window.innerHeight);
    const order = (): ScoreRecord[] => 
      likelyToOpenNext(scoresRef.current, cards(), window.innerHeight, picturesClearedAt());
    const near = () => cardsNearScreen(cards(), window.innerHeight);
    let saver: ReturnType<typeof prepareOpeningPages> | null = null;
    const start = () => {
      window.clearTimeout(startTimer);
      saver ??= prepareOpeningPages(order, near);
    };
    let lookTimer: number | null = null;
    let typed = false;
    // Once things settle: not on every scroll step or keystroke. A search starts it early
    // (remembered: the results changing right after a keystroke sets the wait anew).
    const lookSoon = () => {
      if (lookTimer !== null) window.clearTimeout(lookTimer);
      lookTimer = window.setTimeout(() => {
        lookTimer = null;
        if (typed) start();
        saver?.refresh();
      }, 200);
    };
    const onVisible = () => {
      if (!document.hidden) lookSoon();
    };
    const onTyping = (e: Event) => {
      if (!(e.target instanceof HTMLInputElement) || e.target.type !== 'search') return;
      typed = true;
      lookSoon();
    };
    const startTimer = window.setTimeout(start, 3000);
    const library = document.querySelector('.folio-library');
    const cardsChanged = library ? new MutationObserver(lookSoon) : null;
    if (library) cardsChanged?.observe(library, { childList: true, subtree: true });
    const scroller = libraryScroller();
    scroller?.addEventListener('scroll', lookSoon, { passive: true });
    document.addEventListener('input', onTyping);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(startTimer);
      if (lookTimer !== null) window.clearTimeout(lookTimer);
      cardsChanged?.disconnect();
      scroller?.removeEventListener('scroll', lookSoon);
      document.removeEventListener('input', onTyping);
      document.removeEventListener('visibilitychange', onVisible);
      saver?.stop();
    };
  }, [ready, activeScoreId]);

  const handleWarmScore = useCallback((score: ScoreRecord) => {
    warmScore(score, true);
  }, []);

  const handleOpenScore = useCallback(
    (id: string) => {
      const target = scores.find((s) => s.id === id);
      if (target) {
        warmScore(target, true);
        const bumped = { ...target, lastOpenedAt: Date.now() };
        updateScoreMeta(bumped).catch(() => undefined);
        setScores((prev) => prev.map((s) => (s.id === id ? bumped : s)));
      }
      // Open ReaderView synchronously (0ms!) — cached GPU/disk pages paint on Frame 1
      setActiveScoreId(id);
    },
    [scores],
  );

  // ── Duplicate imports ────────────────────────────────────────────────────────
  // One question at a time: a share-sheet drop can arrive while another import is asking.
  const [duplicateAsk, setDuplicateAsk] = useState<DuplicateAsk | null>(null);
  const duplicateQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const duplicateAnswerRef = useRef<((choice: DuplicateChoice) => void) | null>(null);

  const askDuplicate = useCallback((ask: DuplicateAsk): Promise<DuplicateChoice> => {
    const answer = duplicateQueueRef.current.then(
      () =>
        new Promise<DuplicateChoice>((resolve) => {
          duplicateAnswerRef.current = resolve;
          setDuplicateAsk(ask);
        }),
    );
    duplicateQueueRef.current = answer.catch(() => undefined);
    return answer;
  }, []);

  const handleDuplicateChoice = useCallback((choice: DuplicateChoice) => {
    const resolve = duplicateAnswerRef.current;
    duplicateAnswerRef.current = null;
    setDuplicateAsk(null);
    resolve?.(choice);
  }, []);

  /** Closes whatever import window is open and opens a score already in the library. */
  const openExistingScore = useCallback(
    async (existing: ScoreRecord) => {
      setImportOpen(false);
      setImslpOpen(false);
      setCloudOpen(false);
      setSocialOpen(false);
      setImslpPreview((prev) => {
        if (prev) discardPreviewCaches(prev.score.id);
        return null;
      });
      const bumped = { ...existing, lastOpenedAt: Date.now() };
      warmScore(bumped, true);
      await updateScoreMeta(bumped).catch(() => undefined);
      await refreshLibrary();
      setActiveScoreId(existing.id);
    },
    [refreshLibrary],
  );

  /**
   * Every import into the library goes through here. The exact same PDF under the same title
   * as a library score asks first (the same PDF under another name just imports) (Open it / Import anyway / Cancel, or Skip in a multi-file import); a shared
   * score with someone's annotations is always a new copy. A title already in use gets " (2)".
   * Pass `record` to save one that was already built (an IMSLP preview).
   */
  const importScore = useCallback(
    async (
      pdfBytes: Uint8Array,
      meta: ScoreRecordMeta,
      opts: { batch?: boolean; record?: ScoreRecord } = {},
    ): Promise<{ status: ImportStatus; record?: ScoreRecord }> => {
      // Bulletproof PDF.js parsing + import-time pre-caching of Pages 1–2 to disk so Click #1 is ~5ms!
      const record = opts.record ?? (await buildScoreRecord(pdfBytes, meta));
      const library = await listScores();
      const sharedWithMarks = record.sourceKind === 'shared' && hasMarks(record);
      const existing = sharedWithMarks ? null : await findSamePdf(library, record);
      if (existing) {
        const choice = await askDuplicate({
          existing,
          incomingTitle: record.title,
          batch: Boolean(opts.batch),
        });
        if (choice !== 'import') {
          // A preview's caches belong to the preview, which stays open on Cancel.
          if (!opts.record) discardPreviewCaches(record.id);
          if (choice === 'open') {
            await openExistingScore(existing);
            return { status: 'opened' };
          }
          return { status: 'skipped' };
        }
      }
      const saved: ScoreRecord = {
        ...record,
        title: uniqueTitle(record.title, library.map((s) => s.title)),
      };
      await saveScoreWithPdf(saved, pdfBytes);
      return { status: 'imported', record: saved };
    },
    [askDuplicate, openExistingScore],
  );

  // Bulletproof multi-file batch importer (handles multiple PDFs, images, and .folio files together!)
  const handleImportBatch = useCallback(
    async (
      files: File[],
      meta: {
        title: string;
        composer: string;
        arranger: string;
        artist: string;
        instrumentation: string;
        tags: string[];
      },
      onProgress?: (msg: string) => void,
    ): Promise<BatchImportResult> => {
      // An update to Folio waits until the import is done.
      const release = holdUpdates();
      try {
        const pdfFiles = files.filter(
          (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
        );
        const imageFiles = files.filter((f) => f.type.startsWith('image/'));
        const folioFiles = files.filter((f) => f.name.toLowerCase().endsWith('.folio'));
        const backupFiles: File[] = [];
        for (const f of files) {
          if (
            isLibraryBackupFile(f) ||
            (!pdfFiles.includes(f) &&
              !imageFiles.includes(f) &&
              !folioFiles.includes(f) &&
              (await hasLibraryBackupMagic(f)))
          ) {
            backupFiles.push(f);
          }
        }

        let importedCount = 0;
        let skippedCount = 0;
        const backupSummaries: string[] = [];
        const failures: string[] = [];
        // A file of no known kind is said to be so, never dropped in silence.
        for (const f of files) {
          if (![pdfFiles, imageFiles, folioFiles, backupFiles].some((kind) => kind.includes(f)))
            failures.push(`${f.name}: Folio can't open this kind of file. Add a PDF, a JPEG or a PNG.`);
        }
        // More than one thing to import: a duplicate offers Skip rather than opening it.
        const batch = pdfFiles.length + (imageFiles.length > 0 ? 1 : 0) + folioFiles.length > 1;
        const tally = (status: ImportStatus) => {
          if (status === 'imported') importedCount++;
          else if (status === 'skipped') skippedCount++;
          return status === 'opened';
        };

        // 1. Import each PDF independently so multiple PDFs always all succeed cleanly
        for (let i = 0; i < pdfFiles.length; i++) {
          const f = pdfFiles[i];
          onProgress?.(`Importing PDF ${i + 1} of ${pdfFiles.length}: ${f.name}`);
          try {
            const buf = new Uint8Array(await f.arrayBuffer());
            const typedTitle = pdfFiles.length === 1 ? meta.title.trim() : '';
            // A file downloaded from IMSLP: fill in what IMSLP knows about the work. Anything
            // typed in the import dialog wins; offline, just the cleaned-up file name.
            const imslpFile = parseImslpFileName(f.name);
            if (imslpFile) {
              onProgress?.(`Looking up ${titleFromFileName(f.name)} on IMSLP…`);
            }
            const fromImslp = imslpFile ? await lookupImslpFile(f.name) : null;
            if (imslpFile) {
              onProgress?.(`Importing PDF ${i + 1} of ${pdfFiles.length}: ${fromImslp?.title ?? titleFromFileName(f.name)}`);
            }
            const { status } = await importScore(
              buf,
              {
                title: typedTitle || fromImslp?.title || titleFromFileName(f.name),
                composer: meta.composer.trim() || fromImslp?.composer || '',
                arranger: meta.arranger.trim() || fromImslp?.meta.arranger || '',
                artist: meta.artist,
                instrumentation:
                  meta.instrumentation.trim() || fromImslp?.meta.instrumentation || '',
                details: fromImslp?.meta.details,
                tags: imslpFile ? [...new Set([...meta.tags, 'IMSLP'])] : meta.tags,
                sourceKind: imslpFile ? 'imslp' : 'pdf',
              },
              { batch },
            );
            if (tally(status)) return { importedCount, failures };
          } catch (err) {
            failures.push(`${f.name}: ${importProblem(err)}`);
          }
        }

        // 2. Any pictures become one score, a page each
        if (imageFiles.length > 0) {
          onProgress?.(
            imageFiles.length === 1 ? 'Adding the picture…' : `Putting ${imageFiles.length} pictures into one score…`,
          );
          try {
            const compiledPdf = await imagesToPdf(imageFiles);
            const derivedTitle =
              meta.title || titleFromFileName(imageFiles[0].name);
            const { status } = await importScore(
              compiledPdf,
              {
                title: derivedTitle,
                composer: meta.composer,
                arranger: meta.arranger,
                artist: meta.artist,
                instrumentation: meta.instrumentation,
                tags: meta.tags,
                sourceKind: 'images',
              },
              { batch },
            );
            if (tally(status)) return { importedCount, failures };
          } catch (err) {
            failures.push(`${imageFiles.length === 1 ? imageFiles[0].name : 'Pictures'}: ${importProblem(err)}`);
          }
        }

        // 3. Import any portable .folio score bundles (with annotations + jump buttons + flip timeline!)
        for (const f of folioFiles) {
          onProgress?.(`Importing ${f.name}…`);
          try {
            const text = await f.text();
            const { meta: bundleMeta, pdfBytes } = decodeFolioBundle(text);
            const { status } = await importScore(
              pdfBytes,
              { ...bundleMeta, sourceKind: 'shared' },
              { batch },
            );
            if (tally(status)) return { importedCount, failures };
          } catch (err) {
            failures.push(`${f.name}: ${err instanceof Error ? err.message : 'invalid bundle'}`);
          }
        }

        // 4. Import any full-library .foliolib backup archives
        for (const f of backupFiles) {
          try {
            const res = await importFullLibrary(f, onProgress);
            importedCount += res.importedScores;
            backupSummaries.push(describeLibraryImport(res));
            setSettings(loadSettings());
            bumpTags();
          } catch (err) {
            failures.push(`${f.name}: ${err instanceof Error ? err.message : 'invalid backup'}`);
          }
        }

        await refreshLibrary();
        const onlyBackups = pdfFiles.length + imageFiles.length + folioFiles.length === 0;
        if (onlyBackups && backupSummaries.length > 0) {
          showToast(
            `${backupSummaries.join(' · ')}${failures.length ? ` (${failures.length} failed)` : ''}`,
          );
        } else if (importedCount > 0 || (batch && skippedCount > 0)) {
          const notes = [
            skippedCount ? `${skippedCount} already in your library` : '',
            failures.length ? `${failures.length} failed` : '',
          ].filter(Boolean);
          showToast(
            `Imported ${importedCount} score${importedCount === 1 ? '' : 's'}${
              notes.length ? ` (${notes.join(', ')})` : ''
            }`,
          );
        }
        return { importedCount, failures };
      } finally {
        release();
      }
    },
    [bumpTags, importScore, refreshLibrary, showToast],
  );

  const handleQuickDropFiles = useCallback(
    async (fileList: FileList) => {
      showToast(`Importing ${fileList.length} file${fileList.length === 1 ? '' : 's'}…`);
      const res = await handleImportBatch(Array.from(fileList), {
        title: '',
        composer: '',
        arranger: '',
        artist: '',
        instrumentation: '',
        tags: [],
      });
      if (res.failures.length > 0 && res.importedCount === 0) {
        showToast(`Import failed: ${res.failures[0]}`);
      }
    },
    [handleImportBatch, showToast],
  );

  const handleUpdateScore = useCallback((updated: ScoreRecord) => {
    if (updated.tags.length > 0) {
      rememberUserTags(updated.tags);
    }
    setScores((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    updateScoreMeta(updated).catch(() => undefined);
  }, []);

  const handleConfirmDeleteScores = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        evictScoreEngine(id);
        await deleteScore(id);
        if (activeScoreId === id) {
          setActiveScoreId(null);
        }
      }
      setPendingDeleteScores([]);
      await refreshLibrary();
      showToast(`Deleted ${ids.length} score${ids.length === 1 ? '' : 's'}`);
    },
    [activeScoreId, refreshLibrary, showToast],
  );

  const handleBulkDownload = useCallback(
    async (targets: ScoreRecord[]) => {
      const files: Array<{ name: string; bytes: Uint8Array }> = [];
      for (const s of targets) {
        const bytes = await getScorePdf(s.id);
        if (bytes) files.push({ name: `${safeFileName(s.title)}.pdf`, bytes });
      }
      if (files.length === 0) return;
      if (files.length === 1) {
        triggerDownload(new Blob([files[0].bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), files[0].name);
        showToast('Downloaded 1 PDF');
        return;
      }
      // Several PDFs come as one .zip: one download, not one per score.
      const zip = await buildZip(files);
      const dateStamp = new Date().toISOString().slice(0, 10);
      triggerDownload(zip, `Folio-${files.length}-PDFs-${dateStamp}.zip`);
      showToast(`Downloaded ${files.length} PDFs as one .zip (${formatBackupBytes(zip.size)})`);
    },
    [showToast],
  );

  const handleBulkShareBundles = useCallback(
    async (targets: ScoreRecord[]) => {
      if (targets.length === 1) {
        const bytes = await getScorePdf(targets[0].id);
        if (bytes) setSharingTarget({ score: targets[0], bytes });
        return;
      }
      if (targets.length === 0) return;
      setBulkShare({ scores: targets, wholeLibrary: false });
      setBulkShareOpen(true);
    },
    [],
  );

  const handleBulkFavorite = useCallback(
    (targets: ScoreRecord[]) => {
      const allFav = targets.every((s) => s.favorite);
      for (const s of targets) {
        handleUpdateScore({ ...s, favorite: !allFav });
      }
      // Count only the scores that changed: some may have been favorites already.
      const changed = allFav ? targets.length : targets.filter((s) => !s.favorite).length;
      showToast(
        allFav ? `Removed ${changed} from Favorites` : `Added ${changed} to Favorites`,
      );
    },
    [handleUpdateScore, showToast],
  );

  /** Puts every target in the playlist (add) or takes every target out of it. */
  const handleBulkAddToPlaylist = useCallback(
    (targets: ScoreRecord[], playlistId: string, add = true) => {
      // From a ref: a playlist made a moment ago isn't in this render's list yet.
      const name = playlistsRef.current.find((p) => p.id === playlistId)?.name ?? 'playlist';
      let changed = 0;
      for (const s of targets) {
        const has = s.playlistIds.includes(playlistId);
        if (add && !has) {
          handleUpdateScore({ ...s, playlistIds: [...s.playlistIds, playlistId] });
          changed++;
        } else if (!add && has) {
          handleUpdateScore({ ...s, playlistIds: s.playlistIds.filter((id) => id !== playlistId) });
          changed++;
        }
      }
      const n = (k: number) => `${k} score${k === 1 ? '' : 's'}`;
      const already = targets.length - changed;
      showToast(
        add
          ? changed === 0
            ? `Already in “${name}”`
            : `Added ${n(changed)} to “${name}”${already > 0 ? ` (${already} already there)` : ''}`
          : `Removed ${n(changed)} from “${name}”`,
      );
    },
    [handleUpdateScore, showToast],
  );

  /** Adds a tag to every target (add) or removes it from every target. */
  const handleBulkTag = useCallback(
    (targets: ScoreRecord[], rawTag: string, add: boolean) => {
      const typed = rawTag.trim().replace(/\s+/g, ' ');
      if (!typed || targets.length === 0) return;
      const key = typed.toLowerCase();
      // Reuse the spelling the library already has ("Baroque", not a new "baroque").
      const tag = availableTags.find((t) => t.toLowerCase() === key) ?? typed;
      let changed = 0;
      for (const s of targets) {
        const has = s.tags.some((t) => t.trim().toLowerCase() === key);
        if (add && !has) {
          handleUpdateScore({ ...s, tags: [...s.tags, tag] });
          changed++;
        } else if (!add && has) {
          handleUpdateScore({ ...s, tags: s.tags.filter((t) => t.trim().toLowerCase() !== key) });
          changed++;
        }
      }
      if (add) {
        rememberUserTags([tag]);
        bumpTags();
      }
      const n = (k: number) => `${k} score${k === 1 ? '' : 's'}`;
      showToast(
        add
          ? changed === 0
            ? `Already tagged “${tag}”`
            : `Tagged ${n(changed)} “${tag}”`
          : `Removed “${tag}” from ${n(changed)}`,
      );
    },
    [availableTags, bumpTags, handleUpdateScore, showToast],
  );

  const handleCreatePlaylist = useCallback(
    async (name: string): Promise<string> => {
      const pl: PlaylistRecord = {
        id: safeUuid(),
        name,
        color: '#d97706',
        createdAt: Date.now(),
      };
      await savePlaylist(pl);
      await refreshLibrary();
      // Known right away to bulk actions that run before the next render
      if (!playlistsRef.current.some((p) => p.id === pl.id)) {
        playlistsRef.current = [...playlistsRef.current, pl];
      }
      return pl.id;
    },
    [refreshLibrary],
  );

  const handleDeletePlaylist = useCallback(
    async (id: string) => {
      setPlaylists((prev) => prev.filter((p) => p.id !== id));
      await deletePlaylist(id);
      await refreshLibrary();
    },
    [refreshLibrary],
  );

  /** Changes several scores at once: they show changed together, then each is saved. */
  const updateScores = useCallback((change: (score: ScoreRecord) => ScoreRecord) => {
    const changed = new Map<string, ScoreRecord>();
    for (const s of scoresRef.current) {
      const next = change(s);
      if (next !== s) changed.set(s.id, next);
    }
    if (changed.size > 0) setScores((prev) => prev.map((s) => changed.get(s.id) ?? s));
    return Promise.all([...changed.values()].map((s) => updateScoreMeta(s).catch(() => undefined)));
  }, []);

  /** Renames a playlist. With the name of another one, its scores join that one. Returns the id. */
  const handleRenamePlaylist = useCallback(
    (id: string, name: string): string => {
      const list = playlistsRef.current;
      const playlist = list.find((p) => p.id === id);
      if (!playlist) return id;
      const other = list.find((p) => p.id !== id && p.name.trim().toLowerCase() === name.toLowerCase());
      if (!other) {
        const renamed = { ...playlist, name };
        setPlaylists(list.map((p) => (p.id === id ? renamed : p)));
        void savePlaylist(renamed);
        showToast(`Renamed to “${name}”`);
        return id;
      }
      void updateScores((s) =>
        s.playlistIds.includes(id)
          ? { ...s, playlistIds: [...new Set(s.playlistIds.map((p) => (p === id ? other.id : p)))] }
          : s,
      ).then(() => handleDeletePlaylist(id));
      setPlaylists(list.filter((p) => p.id !== id));
      showToast(`“${playlist.name}” is part of “${other.name}” now`);
      return other.id;
    },
    [handleDeletePlaylist, showToast, updateScores],
  );

  const handleCreateTag = useCallback(
    (name: string) => {
      rememberUserTags([name]);
      bumpTags();
    },
    [bumpTags],
  );

  /** Renames a tag on every score, or takes it off them all (no new name). Returns its spelling. */
  const handleRenameTag = useCallback(
    (tag: string, newName: string | null): string | null => {
      const from = tag.trim().toLowerCase();
      const to = newName?.toLowerCase();
      // Joining another tag, it takes the spelling that one has.
      const name = (to !== from && availableTags.find((t) => t.toLowerCase() === to)) || newName;
      void updateScores((s) => {
        const keys = s.tags.map((t) => t.trim().toLowerCase());
        if (!keys.includes(from)) return s;
        const tags = s.tags.flatMap((t, i) => {
          if (keys[i] !== from) return [t];
          // Once: not again where the score has the other tag too.
          return name && keys.indexOf(from) === i && (to === from || !keys.includes(to!)) ? [name] : [];
        });
        return { ...s, tags };
      });
      removeSavedTag(tag);
      if (name) rememberUserTags([name]);
      bumpTags();
      showToast(name ? `Renamed to “${name}”` : `Deleted the tag “${tag}”`);
      return name;
    },
    [availableTags, bumpTags, showToast, updateScores],
  );

  const handleToggleScoreInPlaylist = useCallback(
    (score: ScoreRecord, playlistId: string) => {
      const exists = score.playlistIds.includes(playlistId);
      const playlistIds = exists
        ? score.playlistIds.filter((id) => id !== playlistId)
        : [...score.playlistIds, playlistId];
      handleUpdateScore({ ...score, playlistIds });
    },
    [handleUpdateScore],
  );

  const handleLibraryExport = useCallback(async (score: ScoreRecord) => {
    const bytes = await getScorePdf(score.id);
    if (bytes) setLibraryExport({ score, bytes });
  }, []);

  const handleOpenShare = useCallback(async (score: ScoreRecord) => {
    const bytes = await getScorePdf(score.id);
    if (bytes) setSharingTarget({ score, bytes });
  }, []);

  const handleImportImslp = useCallback(
    async (
      pdfBytes: Uint8Array,
      title: string,
      composer: string,
      meta?: ImslpScoreMeta,
    ): Promise<ImportStatus> => {
      const { status, record } = await importScore(pdfBytes, {
        ...meta,
        title,
        composer,
        tags: ['IMSLP'],
        sourceKind: 'imslp',
      });
      if (record) {
        await refreshLibrary();
        showToast(`Imported "${record.title}" from IMSLP`);
      }
      return status;
    },
    [importScore, refreshLibrary, showToast],
  );

  // ── IMSLP preview: play a score in the reader before importing it ───────────
  const handlePlayImslp = useCallback(async (req: ImslpPlayRequest) => {
    const score = await buildScoreRecord(req.bytes, {
      ...req.meta,
      title: req.title,
      composer: req.composer,
      tags: ['IMSLP'],
      sourceKind: 'imslp',
    });
    seedScoreBytes(score.id, req.bytes);
    setPreviewError(null);
    setImslpPreview((prev) => {
      if (prev) discardPreviewCaches(prev.score.id);
      return {
        score,
        bytes: req.bytes,
        kind: req.kind,
        edition: req.edition,
        samplePages: req.samplePages,
      };
    });
  }, []);

  const handleExitImslpPreview = useCallback(() => {
    setImslpPreview((prev) => {
      if (prev) discardPreviewCaches(prev.score.id);
      return null;
    });
    setPreviewError(null);
  }, []);

  const handlePreviewFullPdf = useCallback(
    async (file: File) => {
      if (!imslpPreview) return;
      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
        setPreviewError(`"${file.name}" isn't a PDF.`);
        return;
      }
      try {
        await handlePlayImslp({
          bytes: new Uint8Array(await file.arrayBuffer()),
          kind: 'full',
          title: imslpPreview.score.title,
          composer: imslpPreview.score.composer,
          edition: imslpPreview.edition,
          // Keeps IMSLP's details and anything edited while previewing.
          meta: {
            instrumentation: imslpPreview.score.instrumentation,
            arranger: imslpPreview.score.arranger,
            details: imslpPreview.score.details,
          },
        });
      } catch {
        setPreviewError('This file could not be opened as a PDF.');
      }
    },
    [imslpPreview, handlePlayImslp],
  );

  const handleImportImslpPreview = useCallback(async () => {
    if (!imslpPreview || imslpPreview.kind !== 'full') return;
    setPreviewImporting(true);
    setPreviewError(null);
    try {
      // Same id, so pages the reader already rendered stay cached, and whatever was done
      // while previewing (annotations, layout, jump buttons, title edits) comes along.
      const now = Date.now();
      const { record } = await importScore(imslpPreview.bytes, imslpPreview.score, {
        record: { ...imslpPreview.score, addedAt: now, lastOpenedAt: now },
      });
      // Opened: the library copy is showing. Skipped: the preview stays open.
      if (!record) return;
      await refreshLibrary();
      setActiveScoreId(record.id);
      setImslpPreview(null);
      setImslpOpen(false);
      showToast(`Imported "${record.title}" from IMSLP`);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setPreviewImporting(false);
    }
  }, [imslpPreview, importScore, refreshLibrary, showToast]);

  const handleImportCloudFile = useCallback(
    async (bytes: Uint8Array, name: string, isImage: boolean): Promise<ImportStatus> => {
      const pdfBytes = isImage ? await imagesToPdf([bytes]) : bytes;
      const title = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      const { status, record } = await importScore(pdfBytes, { title, sourceKind: 'cloud' });
      if (record) {
        await refreshLibrary();
        showToast(`Imported "${record.title}" from Cloud`);
      }
      return status;
    },
    [importScore, refreshLibrary, showToast],
  );

  const handleAcceptSharedScore = useCallback(
    async (meta: SharedScoreMeta, pdfBytes: Uint8Array): Promise<ImportStatus> => {
      const { status, record } = await importScore(pdfBytes, {
        title: meta.title,
        composer: meta.composer,
        arranger: meta.arranger,
        artist: meta.artist,
        tags: meta.tags,
        layout: meta.layoutJson,
        annotations: meta.annotationsJson,
        jumpMarkers: meta.jumpMarkersJson,
        recordings: meta.annotationsJson?.recordings,
        sourceKind: 'shared',
      });
      if (record) {
        await refreshLibrary();
        showToast(`Added "${record.title}" from ${meta.fromDisplayName}`);
      }
      return status;
    },
    [importScore, refreshLibrary, showToast],
  );

  /** Scores a friend sent together: download the package, then add it like a backup. */
  const acceptPackage = useCallback(
    async (share: SharedScoreMeta, onProgress?: (msg: string) => void): Promise<string> => {
      const file = await downloadPackage(share, (p) =>
        onProgress?.(
          `Downloading ${formatBackupBytes(p.doneBytes)} of ${formatBackupBytes(p.totalBytes)}`,
        ),
      );
      const res = await importFullLibrary(file, onProgress);
      await refreshLibrary();
      bumpTags();
      await dismissSharedScore(share.id, identity.userId).catch(() => undefined);
      setIncomingBanners((prev) => prev.filter((b) => b.id !== share.id));
      refreshSocial(identity.userId).catch(() => undefined);
      const summary = describeLibraryImport(res);
      showToast(`From ${share.fromDisplayName || 'a friend'}: ${summary}`);
      return summary;
    },
    [bumpTags, identity.userId, refreshLibrary, refreshSocial, showToast],
  );
  // A package already being added (from the banner or the Friends inbox) isn't fetched twice.
  const packagesAdding = useRef(new Map<string, Promise<string>>());
  const handleAcceptPackage = useCallback(
    (share: SharedScoreMeta, onProgress?: (msg: string) => void): Promise<string> => {
      const running = packagesAdding.current.get(share.id);
      if (running) return running;
      const job = acceptPackage(share, onProgress).finally(() =>
        packagesAdding.current.delete(share.id),
      );
      packagesAdding.current.set(share.id, job);
      return job;
    },
    [acceptPackage],
  );

  const handleQuickAcceptBanner = useCallback(
    async (share: SharedScoreMeta) => {
      setAddingBannerId(share.id);
      if (share.kind === 'library') {
        try {
          await handleAcceptPackage(share, setBannerProgress);
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Could not add the scores');
        } finally {
          setAddingBannerId(null);
          setBannerProgress(null);
        }
        return;
      }
      try {
        const { meta, pdfBytes } = await fetchSharedScore(share.id);
        const status = await handleAcceptSharedScore(meta, pdfBytes);
        // Cancelled: leave the banner up so it can still be added or dismissed.
        if (status === 'skipped') return;
        await dismissSharedScore(share.id, identity.userId).catch(() => undefined);
        setIncomingBanners((prev) => prev.filter((b) => b.id !== share.id));
        refreshSocial(identity.userId).catch(() => undefined);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not add shared score');
      } finally {
        setAddingBannerId(null);
      }
    },
    [handleAcceptPackage, handleAcceptSharedScore, identity.userId, refreshSocial, showToast],
  );

  // Share-sheet drop box: files sent with the "Send to Folio" shortcut wait on the server
  // until this device picks them up. Checked on open, on returning to the app and again soon
  // after (it may still be sending), and, once the shortcut has been set up or used here, with
  // every check-in while Folio is in use (above).
  const dropBusyRef = useRef(false);
  const dropCheckedAtRef = useRef(0);
  // Always the latest, so importing a file never starts the check over halfway through several.
  const dropToolsRef = useRef({ importScore, refreshLibrary, showToast });
  dropToolsRef.current = { importScore, refreshLibrary, showToast };
  const dropDoneRef = useRef(new Set<string>());
  useEffect(() => {
    if (!serverOnline || !ready) return;
    let cancelled = false;

    const check = async (gapMs = 5_000) => {
      if (dropBusyRef.current || document.visibilityState !== 'visible') return;
      // Coming back can say so twice (shown, then focused): one look is enough.
      if (Date.now() - dropCheckedAtRef.current < gapMs) return;
      dropCheckedAtRef.current = Date.now();
      const { importScore, refreshLibrary, showToast } = dropToolsRef.current;
      const key = getDropKey();
      dropBusyRef.current = true;
      try {
        const drops = await fetchDrops(key);
        if (drops.length) noteDropBoxUse();
        for (const drop of drops) {
          if (cancelled) break;
          // Skip anything already handled (imported, or unreadable) this session.
          if (dropDoneRef.current.has(drop.id)) continue;
          dropDoneRef.current.add(drop.id);
          try {
            const { meta, bytes } = await fetchDropFile(drop.id);
            const pdf = isPdf(bytes);
            // The server names a drop after its file, so an IMSLP download arrives as
            // "IMSLP12345-PMLP678-…". Look it up the way a picked file is (the work number
            // is all the lookup needs), and failing that just drop the prefix.
            const imslpFile = pdf ? parseImslpFileName(meta.title) : null;
            const fromImslp = imslpFile ? await lookupImslpFile(meta.title) : null;
            const { record } = await importScore(pdf ? bytes : await imagesToPdf([bytes]), {
              title: fromImslp?.title || stripImslpPrefix(meta.title),
              composer: fromImslp?.composer || '',
              arranger: fromImslp?.meta.arranger || '',
              instrumentation: fromImslp?.meta.instrumentation || '',
              details: fromImslp?.meta.details,
              tags: imslpFile ? ['IMSLP'] : undefined,
              sourceKind: imslpFile ? 'imslp' : pdf ? 'pdf' : 'images',
            });
            // Whatever was chosen for a duplicate, this drop has been dealt with.
            await clearDrop(drop.id, key).catch(() => undefined);
            if (record) {
              await refreshLibrary();
              showToast(`Added "${record.title}" from the share sheet`);
            }
          } catch {
            showToast(`Couldn't add "${drop.title}" from the share sheet`);
          }
        }
      } catch {
        // Offline or server hiccup: try again next time
      } finally {
        dropBusyRef.current = false;
      }
    };

    let later = 0;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void check();
      window.clearTimeout(later);
      later = window.setTimeout(() => void check(), 12_000);
    };
    // The Friends window's quick check-ins needn't look every time.
    checkDropsRef.current = () => void check(25_000);
    void check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      checkDropsRef.current = null;
      window.clearTimeout(later);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [serverOnline, ready]);

  // Back to the library from a score. The library already has every change made while
  // reading; reading it again waits until the library is back on screen, so going back is
  // one quick frame. The score is remembered for Forward (below).
  const lastLeftScoreRef = useRef<string | null>(null);
  const handleBackToLibrary = useCallback(() => {
    lastLeftScoreRef.current = activeScoreId;
    setActiveScoreId(null);
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(() => void refreshLibrary(), { timeout: 1500 });
    } else {
      window.setTimeout(() => void refreshLibrary(), 300);
    }
  }, [activeScoreId, refreshLibrary]);

  // Back and Forward as in a browser, on a computer: the mouse's side buttons, a keyboard's
  // Back/Forward keys and Alt+←/→. Back closes the open window (as Esc does), else leaves the
  // score (or an IMSLP preview); Forward from the library goes back into the score just left.
  // The browser's own Back is held off, so Folio never leaves the page it is on.
  const backForwardRef = useRef({ back: () => {}, forward: () => {} });
  backForwardRef.current = {
    back: () => {
      const dialogs = openModalDialogs();
      const top = dialogs[dialogs.length - 1] as (HTMLDialogElement & { requestClose?: () => void }) | undefined;
      if (top) {
        if (top.requestClose) top.requestClose();
        // Older browsers: as Esc does, unless the window holds itself open.
        else if (top.dispatchEvent(new Event('cancel', { cancelable: true }))) top.close();
      } else if (imslpPreview) {
        handleExitImslpPreview();
      } else if (activeScoreId !== null) {
        handleBackToLibrary();
      }
    },
    forward: () => {
      const id = lastLeftScoreRef.current;
      if (activeScoreId !== null || imslpPreview || openModalDialogs().length) return;
      if (id && scores.some((s) => s.id === id)) handleOpenScore(id);
    },
  };
  useEffect(() => {
    const BACK = 3;
    const FORWARD = 4;
    const hold = (e: MouseEvent) => {
      if (e.button === BACK || e.button === FORWARD) e.preventDefault();
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== BACK && e.button !== FORWARD) return;
      e.preventDefault();
      if (e.button === BACK) backForwardRef.current.back();
      else backForwardRef.current.forward();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target;
      if (el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))) return;
      const back = e.key === 'BrowserBack' || (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft');
      const forward =
        e.key === 'BrowserForward' || (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight');
      if (!back && !forward) return;
      e.preventDefault();
      if (back) backForwardRef.current.back();
      else backForwardRef.current.forward();
    };
    window.addEventListener('mousedown', hold);
    window.addEventListener('auxclick', hold);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', hold);
      window.removeEventListener('auxclick', hold);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const covering = imslpPreview !== null || (activeScoreId !== null && scores.some((s) => s.id === activeScoreId));
  // The page itself never scrolls (services/libraryScroll.ts), but Safari on iPad may still push
  // it up for the keyboard: a score opened from a search with the keyboard still up was shown
  // shifted, its top out of reach. So the field is let go, and the page put back at the top.
  useLayoutEffect(() => {
    if (!covering) return;
    const root = document.documentElement;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) focused.blur();
    root.classList.add('folio-reading');
    // Put back unless someone is typing in the reader, where it is bringing the field into view.
    const keepTop = () => {
      if (window.scrollY === 0) return;
      const el = document.activeElement;
      if (el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))) return;
      window.scrollTo(0, 0);
    };
    keepTop();
    window.addEventListener('scroll', keepTop, { passive: true });
    window.visualViewport?.addEventListener('resize', keepTop);
    return () => {
      window.removeEventListener('scroll', keepTop);
      window.visualViewport?.removeEventListener('resize', keepTop);
      root.classList.remove('folio-reading');
    };
  }, [covering]);

  // The picture of the library shown while the app started: the library takes over from it,
  // and a score tapped on it opens.
  useLayoutEffect(() => {
    if (bootError) handOverStartPicture('now');
    if (!ready) return;
    const tapped = takeEarlyTap();
    const opens = tapped !== null && scores.some((s) => s.id === tapped);
    handOverStartPicture(opens ? 'now' : 'covers');
    if (opens) handleOpenScore(tapped);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the library appears
  }, [ready, bootError]);

  // The picture for the next start: taken a moment after the library changes, and as Folio
  // goes out of sight. With a score open then, the library under it catches up first (the
  // score you're reading is now the last opened), which nobody sees: the page is hidden.
  const [catchUp, setCatchUp] = useState(false);
  const shownByLibrary = useMemo(
    () => librarySignature(scores, JSON.stringify([playlists, settings])),
    [scores, playlists, settings],
  );
  const shownByLibraryRef = useRef(shownByLibrary);
  shownByLibraryRef.current = shownByLibrary;
  const libraryIds = useMemo(() => new Set(scores.map((s) => s.id)), [scores]);
  const knownIdsRef = useRef(libraryIds);
  useEffect(() => {
    if (!ready) return;
    const gone = [...knownIdsRef.current].some((id) => !libraryIds.has(id));
    knownIdsRef.current = libraryIds;
    if (gone) forgetStartPictures();
  }, [ready, libraryIds]);
  useEffect(() => {
    if (!ready || covering) return;
    let idle = 0;
    const t = window.setTimeout(() => {
      const save = () => void saveStartPictureSoon(shownByLibrary);
      if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(save, { timeout: 3000 });
      else save();
    }, 2000);
    return () => {
      window.clearTimeout(t);
      if (idle) cancelIdleCallback(idle);
    };
  }, [ready, covering, shownByLibrary, theme]);
  useEffect(() => {
    if (!ready) return;
    const onHidden = () => {
      if (!document.hidden) return;
      const root = document.documentElement;
      if (!root.classList.contains('folio-reading')) {
        saveStartPicture(shownByLibraryRef.current);
        return;
      }
      flushSync(() => setCatchUp(true));
      root.classList.remove('folio-reading');
      saveStartPicture(shownByLibraryRef.current);
      root.classList.add('folio-reading');
      setCatchUp(false);
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [ready]);

  if (bootError) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center">
        <div className="max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm font-semibold text-red-500">
            Failed to initialize Rust WASM engine
          </p>
          <p className="mt-2 text-xs text-[var(--text-muted)]">{bootError}</p>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
        Starting Folio…
      </div>
    );
  }

  const activeScore = scores.find((s) => s.id === activeScoreId) ?? null;
  const readerOpen = imslpPreview !== null || activeScore !== null;

  return (
    <>
      {/* Under an open score the library keeps its layout and scroll but isn't drawn,
          focused or read out, and the page doesn't scroll (folio-reading in index.css). */}
      <LibraryCoveredContext value={readerOpen}>
        <KeptLibrary
          frozen={readerOpen && !catchUp}
          scores={scores}
          playlists={playlists}
          settings={settings}
          theme={theme}
          serverOnline={serverOnline}
          inboxCount={inbox.length}
          onlineFriendsCount={onlineFriends}
          toastMessage={toastMessage}
          onOpenThemes={() => setThemePickerOpen(true)}
          onUpdateSettings={handleUpdateSettings}
          onOpenScore={handleOpenScore}
          onWarmScore={handleWarmScore}
          onToggleFavorite={(s) =>
            handleUpdateScore({ ...s, favorite: !s.favorite })
          }
          onEditScoreInfo={setEditingInfoScore}
          onShareScore={handleOpenShare}
          onExportScore={handleLibraryExport}
          onRequestDeleteScores={setPendingDeleteScores}
          onBulkDownload={handleBulkDownload}
          onBulkShareBundles={handleBulkShareBundles}
          onBulkFavorite={handleBulkFavorite}
          onBulkAddToPlaylist={handleBulkAddToPlaylist}
          onBulkTag={handleBulkTag}
          availableTags={availableTags}
          onCreatePlaylist={handleCreatePlaylist}
          onDeletePlaylist={handleDeletePlaylist}
          onCreateTag={handleCreateTag}
          onRenamePlaylist={handleRenamePlaylist}
          onRenameTag={handleRenameTag}
          onToggleScoreInPlaylist={handleToggleScoreInPlaylist}
          onOpenImport={() => setImportOpen(true)}
          onOpenImslp={() => setImslpOpen(true)}
          onOpenCloud={() => setCloudOpen(true)}
          onOpenBackup={() => setBackupOpen(true)}
          onOpenSocial={() => {
            setSocialOpen(true);
            if (serverOnline) refreshSocial().catch(() => undefined);
          }}
          onQuickDropFiles={handleQuickDropFiles}
        />
      </LibraryCoveredContext>

      {/* Keyed by score id: a new preview gets a fresh reader, while importing a preview
          (same id) carries on in the same reader without reloading. */}
      {readerOpen && (
        // Above the library's bars (z 20 and 30), which stay where they are behind it.
        <div className="fixed inset-0 z-40 bg-[var(--bg-canvas)]">
          {imslpPreview ? (
            <ReaderView
              key={`reader:${imslpPreview.score.id}`}
              score={imslpPreview.score}
              playlists={playlists}
              availableTags={availableTags}
              onTagsChanged={bumpTags}
              onUpdateScore={(updated) =>
                setImslpPreview((prev) =>
                  prev && prev.score.id === updated.id ? { ...prev, score: updated } : prev,
                )
              }
              onOpenThemes={() => setThemePickerOpen(true)}
              onPresenceChange={() => undefined}
              onBack={handleExitImslpPreview}
              backLabel="Back to IMSLP"
              headerAccessory={
                <PreviewBar
                  kind={imslpPreview.kind}
                  edition={imslpPreview.edition}
                  samplePages={imslpPreview.samplePages}
                  importing={previewImporting}
                  error={previewError}
                  onImport={handleImportImslpPreview}
                  onLoadFullPdf={handlePreviewFullPdf}
                />
              }
            />
          ) : activeScore ? (
            <ReaderView
              key={`reader:${activeScore.id}`}
              score={activeScore}
              playlists={playlists}
              availableTags={availableTags}
              onTagsChanged={bumpTags}
              onUpdateScore={handleUpdateScore}
              onShareScore={() => handleOpenShare(activeScore)}
              onOpenThemes={() => setThemePickerOpen(true)}
              onPresenceChange={(page) => {
                if (!serverOnline) return;
                updateLivePresence(
                  identity.userId,
                  page === null
                    ? null
                    : {
                        scoreTitle: activeScore.title,
                        composer: activeScore.composer,
                        page,
                        totalPages: activeScore.pageCount,
                        updatedAt: Date.now(),
                      },
                );
              }}
              onBack={handleBackToLibrary}
            />
          ) : null}
        </div>
      )}

      <ImportDialog
        open={importOpen}
        availableTags={availableTags}
        onTagsChanged={bumpTags}
        onImportBatch={handleImportBatch}
        onClose={() => setImportOpen(false)}
        serverOnline={serverOnline}
      />

      <ScoreInfoModal
        open={editingInfoScore !== null}
        score={editingInfoScore}
        playlists={playlists}
        availableTags={availableTags}
        onTagsChanged={bumpTags}
        onSave={handleUpdateScore}
        onClose={() => setEditingInfoScore(null)}
      />

      <ImslpModal
        open={imslpOpen}
        suspended={imslpPreview !== null}
        onPlay={handlePlayImslp}
        onImportImslpPdf={handleImportImslp}
        onClose={() => setImslpOpen(false)}
      />

      <CloudModal
        open={cloudOpen}
        initialProvider={cloudInitialProvider}
        scores={scores}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onImportCloudFile={handleImportCloudFile}
        onQuickDropFiles={handleQuickDropFiles}
        onClose={() => setCloudOpen(false)}
      />

      {/* Library sync: shown only for a big sync, or when it needs a sign-in. It watches sync
          itself, so sync progress never re-renders the whole app. */}
      {activeScoreId === null && (
        <LibrarySyncPill
          raised={updateReady}
          pausedHidden={settings.hideSyncPaused}
          onHidePaused={() => {
            handleUpdateSettings({ ...settings, hideSyncPaused: true });
            showToast('Hidden. The Cloud button keeps a dot while sync is paused.');
          }}
          onOpen={(provider) => {
            setCloudInitialProvider(provider);
            setCloudOpen(true);
          }}
        />
      )}

      {updateReady && activeScoreId === null && (
        <FloatingPill
          className="bottom-[calc(5rem+env(safe-area-inset-bottom))] left-4"
          onClick={applyUpdate}
          onHide={() => {
            dismissUpdate();
            showToast('Hidden. The new version starts by itself after you leave Folio.');
          }}
          hideLabel="Hide the New version button"
        >
          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden />
          <span className="truncate">New version ready · Restart</span>
        </FloatingPill>
      )}

      <WithFriends>
        {(friends) => (
          <SocialModal
            open={socialOpen}
            serverOnline={serverOnline}
            identity={identity}
            friends={friends}
            inbox={inbox}
            onIdentityUpdated={setIdentity}
            onRefreshSocial={() => refreshSocial()}
            onAcceptSharedScore={handleAcceptSharedScore}
            onAcceptPackage={handleAcceptPackage}
            pendingInvite={pendingInvite}
            onInviteHandled={() => setPendingInvite(null)}
            onClose={() => {
              setSocialOpen(false);
              setPendingInvite(null);
            }}
          />
        )}
      </WithFriends>

      {bulkShare && (
        <WithFriends>
          {(friends) => (
            <BulkShareDialog
              open={bulkShareOpen}
              scores={bulkShare.scores}
              wholeLibrary={bulkShare.wholeLibrary}
              serverOnline={serverOnline}
              identity={identity}
              friends={friends}
              onOpenFriends={() => {
                setBulkShareOpen(false);
                setSocialOpen(true);
                if (serverOnline) refreshSocial().catch(() => undefined);
              }}
              onToast={showToast}
              onClose={() => setBulkShareOpen(false)}
            />
          )}
        </WithFriends>
      )}

      <WithFriends>
        {(friends) => (
          <ShareModal
            open={sharingTarget !== null}
            score={sharingTarget?.score ?? null}
            pdfBytes={sharingTarget?.bytes ?? null}
            serverOnline={serverOnline}
            identity={identity}
            friends={friends}
            onClose={() => setSharingTarget(null)}
          />
        )}
      </WithFriends>

      <ConfirmDeleteDialog
        scores={pendingDeleteScores}
        onConfirm={handleConfirmDeleteScores}
        onCancel={() => setPendingDeleteScores([])}
      />

      <DuplicateDialog ask={duplicateAsk} onChoose={handleDuplicateChoice} />
      {libraryExport && (
        <ExportDialog
          open={true}
          score={libraryExport.score}
          pdfBytes={libraryExport.bytes}
          onClose={() => setLibraryExport(null)}
        />
      )}

      {/* Hundreds of swatches: built the first time it opens, not with every library. */}
      <OpenedOnce open={themePickerOpen}>
        <ThemePickerModal
          open={themePickerOpen}
          activeTheme={theme}
          onSelectTheme={setTheme}
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onClose={() => setThemePickerOpen(false)}
        />
      </OpenedOnce>

      <LibraryBackupModal
        open={backupOpen}
        scoreCount={scores.length}
        playlistCount={playlists.length}
        onSendToFriend={() => {
          setBackupOpen(false);
          setBulkShare({ scores, wholeLibrary: true });
          setBulkShareOpen(true);
        }}
        onLibraryRestored={async (summary) => {
          setSettings(loadSettings());
          bumpTags();
          await refreshLibrary();
          showToast(summary);
        }}
        onClose={() => setBackupOpen(false)}
      />

      {/* Instant live pop-up banner when a friend sends you a score */}
      {incomingBanners.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 top-14 z-50 flex flex-col items-center gap-2 px-3">
          {incomingBanners.slice(0, 2).map((share) => {
            const notes = loadFriendNotes();
            const senderLabel = notes[share.fromUserId]
              ? `${share.fromDisplayName || 'Friend'} (${notes[share.fromUserId]})`
              : share.fromDisplayName || 'A friend';
            const busy = addingBannerId === share.id;
            return (
              <div
                key={share.id}
                role="status"
                className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/50 bg-[var(--bg-surface)] px-4 py-2.5 shadow-2xl"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {share.kind === 'library'
                      ? `${senderLabel} sent you ${share.scoreCount ?? 'some'} score${share.scoreCount === 1 ? '' : 's'}`
                      : <>{senderLabel} sent you &ldquo;{share.title}&rdquo;</>}
                  </p>
                  <p className="truncate text-[11px] text-[var(--text-muted)]" aria-live="polite">
                    {busy && bannerProgress
                      ? bannerProgress
                      : share.kind === 'library'
                        ? `${formatBackupBytes(share.totalBytes ?? 0)} · with markings, tags & layout`
                        : `${share.pageCount} page${share.pageCount === 1 ? '' : 's'} · includes annotations & layout`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleQuickAcceptBanner(share)}
                    className="rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs hover:opacity-90 active:scale-95 disabled:opacity-50"
                  >
                    {busy ? 'Adding…' : share.kind === 'library' ? 'Add all' : 'Add'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setIncomingBanners((prev) => prev.filter((b) => b.id !== share.id))
                    }
                    aria-label="Dismiss notification"
                    className="flex h-7 w-7 items-center justify-center rounded-full text-xs text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
