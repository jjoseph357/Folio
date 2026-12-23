import React, {
  startTransition,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowLeftRight,
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpWideNarrow,
  BookOpen,
  Check,
  CheckSquare,
  Clock,
  Cloud,
  Download,
  FileMusic,
  Library,
  ListMusic,
  Minus,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Search,
  Share2,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
  Trophy,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  PlaylistRecord,
  ScoreRecord,
} from '../types/score';
import { getThemeLabel, type ThemeId } from '../themes/themes';
import { coloringMarks, lastOpenedScoreId, marksOf, openedMarks, shelfMarks } from '../services/scoreMarks';
import { SyncPausedDot } from './LibrarySyncCard';
import { AnnotatedThumbnail } from './AnnotatedThumbnail';
import { LabelModal, type LibraryLabel } from './LabelModal';
import { LabelsModal } from './LabelsModal';
import { InstallAppBanner } from './InstallAppBanner';
import { LibraryOverview, type OverviewItem, type OverviewRecent } from './LibraryOverview';
import { LibraryCoveredContext } from './libraryCover';
import { useFileDrop } from './useFileDrop';
import { countTags, hasEveryTag, renameChosen, tagKey } from '../services/tagFilter';
import { groupComposers, UNKNOWN_COMPOSER } from '../utils/composerNames';
import { titleLetter } from '../utils/titleLetter';
import { loadThumbnail } from '../storage/db';
import {
  makeScoreSearch,
  normalizeForSearch,
  scoreSearchText,
} from '../services/scoreDetails';

type SortKey = 'lastOpened' | 'dateAdded' | 'title' | 'composer' | 'year' | 'pages';
const SORT_KEYS: SortKey[] = ['lastOpened', 'dateAdded', 'title', 'composer', 'year', 'pages'];

/** What each sort's two directions are called: [the usual one, reversed]. */
const SORT_DIRECTIONS: Record<SortKey, [string, string]> = {
  lastOpened: ['Recent first', 'Least recent first'],
  dateAdded: ['Newest first', 'Oldest first'],
  title: ['A–Z', 'Z–A'],
  composer: ['A–Z', 'Z–A'],
  year: ['Oldest first', 'Newest first'],
  pages: ['Shortest first', 'Longest first'],
};
const SORT_REVERSED_KEY = 'folio-library-sort-reversed-v1';
const SORT_KEY = 'folio-library-sort-v1';

/**
 * Folio has never run in this browser: read when this module loads, before App creates the
 * identity on its first render. A first visit starts sorted by title; anyone who's used Folio
 * before keeps the order they've been seeing.
 */
const FIRST_VISIT = (() => {
  try {
    return localStorage.getItem('folio-user-identity-v1') === null;
  } catch {
    return false;
  }
})();

/**
 * The year a score was written, as a number for sorting: "1838–39" and "c. 1720" give
 * their first year, "18th century" its middle. Null when there's no year to go by.
 */
function yearOf(score: ScoreRecord): number | null {
  const text = score.details?.year?.trim();
  if (!text) return null;
  const year = text.match(/(?:^|\D)(1\d{3}|20\d{2})(?!\d)/);
  if (year) return Number(year[1]);
  const century = text.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+century\b/i);
  if (century) return (Number(century[1]) - 1) * 100 + 50;
  return null;
}

/** Overview landmark for a year: its decade. */
function decadeLabel(year: number | null): string {
  return year === null ? 'No year' : `${Math.floor(year / 10) * 10}s`;
}

/** Overview landmark for a page count: short pieces first, in a few plain ranges. */
function lengthBucket(pages: number): string {
  if (pages <= 0) return 'Unknown length';
  if (pages === 1) return '1 page';
  if (pages <= 3) return '2–3 pages';
  if (pages <= 6) return '4–6 pages';
  if (pages <= 12) return '7–12 pages';
  if (pages <= 25) return '13–25 pages';
  return '26+ pages';
}

interface LibraryViewProps {
  scores: ScoreRecord[];
  playlists: PlaylistRecord[];
  settings: AppSettings;
  theme: ThemeId;
  serverOnline: boolean;
  inboxCount: number;
  onlineFriendsCount: number;
  toastMessage: string | null;
  onOpenThemes: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onOpenScore: (id: string) => void;
  onWarmScore: (score: ScoreRecord) => void;
  onToggleFavorite: (score: ScoreRecord) => void;
  onEditScoreInfo: (score: ScoreRecord) => void;
  onShareScore: (score: ScoreRecord) => void;
  onExportScore: (score: ScoreRecord) => void;
  onRequestDeleteScores: (targets: ScoreRecord[]) => void;
  onBulkDownload: (targets: ScoreRecord[]) => Promise<void>;
  onBulkShareBundles: (targets: ScoreRecord[]) => Promise<void>;
  onBulkFavorite: (targets: ScoreRecord[]) => void;
  /** add=false takes every target out of the playlist instead. */
  onBulkAddToPlaylist: (targets: ScoreRecord[], playlistId: string, add?: boolean) => void;
  /** Adds the tag to every target, or (add=false) removes it from every target. */
  onBulkTag: (targets: ScoreRecord[], tag: string, add: boolean) => void;
  /** Every tag the user has made, for the bulk Tag menu. */
  availableTags: string[];
  onCreatePlaylist: (name: string) => Promise<string>;
  onDeletePlaylist: (id: string) => Promise<void>;
  /** Keeps a tag no score has yet. */
  onCreateTag: (name: string) => void;
  /** Returns the playlist's id: another one's when it joined that one. */
  onRenamePlaylist: (id: string, name: string) => string;
  /** Without a new name the tag goes. Returns the name it has now. */
  onRenameTag: (tag: string, name: string | null) => string | null;
  onToggleScoreInPlaylist: (score: ScoreRecord, playlistId: string) => void;
  onOpenImport: () => void;
  onOpenImslp: () => void;
  onOpenCloud: () => void;
  onOpenBackup: () => void;
  onOpenSocial: () => void;
  onQuickDropFiles: (files: FileList) => Promise<void>;
}

const RECENT_OPTIONS = [0, 4, 6, 8, 12, 20];

// Where the library was scrolled to, so coming back from a score lands you where you left.
// Cards off screen are drawn as placeholders until they're near the view, so a bare
// scrollY lands somewhere else once the page is rebuilt. Instead we remember which cards
// were on screen and how far down the window each one sat, and put one of them back.
interface LibraryScrollMemory {
  y: number;
  anchors: { id: string; top: number }[];
}
let savedLibraryScroll: LibraryScrollMemory | null = null;
// A card's measured height, so the rebuilt page is the right height from its first frame. Kept
// for the next visit too, for this width: a height that turned out wrong has the browser work
// out every place in the library twice as it starts.
const CARD_HEIGHT_KEY = 'folio-card-height-v1';
let savedCardHeight = (() => {
  try {
    const [width, height] = (localStorage.getItem(CARD_HEIGHT_KEY) ?? '').split(':');
    return Number(width) === window.innerWidth && /^\d+px$/.test(height) ? height : '';
  } catch {
    return '';
  }
})();
// The search, tab and tags you were looking through, kept while you read a score.
const savedLibraryView = {
  query: '',
  collection: 'all' as 'all' | 'favorites' | string,
  tags: [] as string[],
};
// The score last opened from the library. With "Last Opened" it jumps to the front once
// you come back, so it's the one card not to line up on.
let lastOpenedFromLibrary: string | null = null;
// Cards drawn in the first frame: a screenful (columns as the grid lays them out, rows
// as tall as the smallest card), then a chunk per frame after that.
function screenColumns(): number {
  if (typeof window === 'undefined') return 4;
  const w = window.innerWidth;
  return w >= 1280 ? 5 : w >= 1024 ? 4 : w >= 640 ? 3 : 2;
}
function firstScreenCards(): number {
  if (typeof window === 'undefined') return 24;
  const w = window.innerWidth;
  const cols = screenColumns();
  // A card is about its column width tall plus ~90px of text. Rounding the row count
  // up covers a grid that starts near the top; the rest is built in the next frames.
  const colW = (w - (w >= 640 ? 120 : 32) - 20 * (cols - 1)) / cols;
  const rows = Math.max(2, Math.ceil(window.innerHeight / (colW + 90 + 20)));
  return cols * rows;
}
const FIRST_CARDS = firstScreenCards();
// Small enough that building a chunk fits in a frame with room to spare.
const CARD_CHUNK = 16;
/** Libraries up to this size keep every card built; bigger ones build those near the screen. */
const KEEP_ALL_CARDS = 240;
// Longest a chunk of cards waits for the pictures of the cards before it.
const PICTURE_WAIT = 300;
/**
 * Bigger libraries lay their cards out in blocks of this many, each its own grid: whole rows
 * of 2, 3, 4 or 5 columns, so it looks like one. A change then only touches the blocks it is
 * in; with one grid, each step of a scroll built and laid out all 1,500 places again.
 */
const CARDS_PER_BLOCK = 60;
const CARD_GRID = 'grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';
/**
 * Whether the browser holds the page still while cards above the screen fill in and turn out a
 * little taller or shorter. Safari doesn't: there they are built in the same frame as the
 * screen, or what you are looking at would move a moment later.
 */
const KEEPS_PLACE = typeof CSS !== 'undefined' && CSS.supports('overflow-anchor', 'auto');
/** Cards [from, to) in grid order. */
type NearRange = readonly [number, number];

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

// One collator for every sort: localeCompare can build one per comparison.
let collator: Intl.Collator | null = null;
function titleOrder(): Intl.Collator {
  collator ??= new Intl.Collator();
  return collator;
}

// One formatter for every card: building one per call is slow across a large library.
let monthFormat: Intl.DateTimeFormat | null = null;
function monthLabel(ts: number): string {
  if (!ts) return 'Never';
  monthFormat ??= new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
  return monthFormat.format(ts);
}

function pagesLabel(n: number): string {
  return n === 1 ? '1 page' : `${n} pages`;
}

function bestBpmFor(score: ScoreRecord): number | null {
  let best = 0;
  for (const a of score.practiceLog) {
    if (a.success && a.bpm > best) best = a.bpm;
  }
  return best > 0 ? best : null;
}

interface BulkMenuProps {
  kind: 'tag' | 'playlist';
  targets: ScoreRecord[];
  input: string;
  onInput: (value: string) => void;
  availableTags: string[];
  playlists: PlaylistRecord[];
  onTag: (tag: string, add: boolean) => void;
  onPlaylist: (playlistId: string, add: boolean) => void;
  onCreatePlaylist: (name: string) => Promise<void>;
}

/**
 * A row of chips in a score's "…" menu: its tags, or its playlists. Tap a chip to put the
 * score in or take it out. "+ New" opens a small field (only when tapped, so the iPad
 * keyboard doesn't jump up with the menu); typing there also narrows the chips, and Return
 * adds the one typed, making it when there is none by that name.
 */
function QuickChips({
  icon,
  title,
  items,
  onToggle,
  newLabel,
  placeholder,
  maxLength,
  onCreate,
}: {
  icon: React.ReactNode;
  title: string;
  items: { id: string; label: string; on: boolean }[];
  onToggle: (id: string, on: boolean) => void;
  newLabel: string;
  placeholder: string;
  maxLength: number;
  onCreate: (name: string) => void | Promise<void>;
}) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const typed = text.trim().replace(/\s+/g, ' ');
  const key = typed.toLowerCase();
  const shown = key ? items.filter((i) => i.label.toLowerCase().includes(key)) : items;
  const exact = key ? items.find((i) => i.label.trim().toLowerCase() === key) : undefined;

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!typed || busy) return;
    if (exact) {
      if (!exact.on) onToggle(exact.id, true);
    } else {
      setBusy(true);
      try {
        await onCreate(typed);
      } finally {
        setBusy(false);
      }
    }
    setText('');
  };

  return (
    <div className="my-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
        {icon}
        <span>{title}</span>
      </div>
      <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
        {shown.map((i) => (
          <button
            key={i.id}
            type="button"
            aria-pressed={i.on}
            onClick={() => onToggle(i.id, !i.on)}
            className={`inline-flex h-8 max-w-full items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors ${
              i.on
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
            }`}
          >
            {i.on && <Check className="h-3 w-3 shrink-0" />}
            <span className="truncate">{i.label}</span>
          </button>
        ))}
        {!typing && (
          <button
            type="button"
            onClick={() => setTyping(true)}
            className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-medium text-[var(--accent)] ring-1 ring-[var(--accent)]/40 ring-inset hover:bg-[var(--accent)]/10"
          >
            <Plus className="h-3.5 w-3.5" />
            {newLabel}
          </button>
        )}
      </div>
      {typing && (
        <form onSubmit={submit} className="mt-2 flex items-center gap-1.5">
          <input
            autoFocus
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Esc leaves the field, not the whole menu.
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setText('');
                setTyping(false);
              }
            }}
            maxLength={maxLength}
            placeholder={placeholder}
            aria-label={placeholder}
            enterKeyHint="done"
            className="h-9 min-w-0 flex-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 text-sm outline-none focus:ring-1 focus:ring-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!typed || busy}
            className="h-9 shrink-0 rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-35"
          >
            {exact ? (exact.on ? 'Added' : 'Add') : 'Create'}
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * The Tag / Playlist menu above the selection bar. Each row shows whether all, some or
 * none of the selected scores have it; tapping adds it to all of them (or, when they all
 * have it already, takes it off all of them). Typing finds a tag or playlist, or makes one.
 */
function BulkMenu({
  kind,
  targets,
  input,
  onInput,
  availableTags,
  playlists,
  onTag,
  onPlaylist,
  onCreatePlaylist,
}: BulkMenuProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  // Type straight away with a keyboard; on touch, don't throw the on-screen keyboard up.
  useEffect(() => {
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      inputRef.current?.focus();
    }
  }, [kind]);

  const total = targets.length;
  const typed = input.trim().replace(/\s+/g, ' ');
  const typedKey = typed.toLowerCase();

  const rows = useMemo(() => {
    if (kind === 'tag') {
      return availableTags.map((tag) => {
        const k = tag.toLowerCase();
        return {
          id: tag,
          label: tag,
          have: targets.filter((s) => s.tags.some((t) => t.trim().toLowerCase() === k)).length,
        };
      });
    }
    return playlists.map((pl) => ({
      id: pl.id,
      label: pl.name,
      have: targets.filter((s) => s.playlistIds.includes(pl.id)).length,
    }));
  }, [kind, availableTags, playlists, targets]);

  const shown = typedKey ? rows.filter((r) => r.label.toLowerCase().includes(typedKey)) : rows;
  const exact = typedKey ? rows.find((r) => r.label.trim().toLowerCase() === typedKey) : undefined;

  const apply = (id: string, add: boolean) => {
    if (kind === 'tag') onTag(id, add);
    else onPlaylist(id, add);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typed || busy) return;
    if (exact) {
      apply(exact.id, true);
    } else if (kind === 'tag') {
      onTag(typed, true);
    } else {
      setBusy(true);
      try {
        await onCreatePlaylist(typed);
      } finally {
        setBusy(false);
      }
    }
    onInput('');
  };

  const noun = total === 1 ? '1 score' : `${total} scores`;
  return (
    <div
      role="dialog"
      aria-label={kind === 'tag' ? `Tag ${noun}` : `Add ${noun} to a playlist`}
      onClick={(e) => e.stopPropagation()}
      className="absolute bottom-full left-1/2 mb-2 flex w-[min(18rem,calc(100vw-1.5rem))] -translate-x-1/2 flex-col gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[var(--text-primary)] shadow-xl"
    >
      <p className="px-1 pt-0.5 text-[11px] font-semibold text-[var(--text-muted)]">
        {kind === 'tag' ? `Tag ${noun}` : `Add ${noun} to a playlist`}
      </p>
      <form onSubmit={submit} className="flex items-center gap-1">
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => onInput(e.target.value)}
          maxLength={kind === 'tag' ? 40 : 60}
          placeholder={kind === 'tag' ? 'New tag, or find one…' : 'New playlist, or find one…'}
          aria-label={kind === 'tag' ? 'Tag name' : 'Playlist name'}
          enterKeyHint="done"
          className="min-w-0 flex-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={!typed || busy}
          className="shrink-0 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-35"
        >
          {exact || kind === 'tag' ? 'Add' : 'Create'}
        </button>
      </form>

      <div className="flex max-h-56 flex-col overflow-y-auto overscroll-contain">
        {shown.map((r) => {
          const all = r.have === total;
          const some = r.have > 0 && !all;
          return (
            <button
              key={r.id}
              type="button"
              role="checkbox"
              aria-checked={all ? true : some ? 'mixed' : false}
              onClick={() => apply(r.id, !all)}
              title={
                all
                  ? `All selected scores have it. Click to remove it from them.`
                  : `Add to all selected scores`
              }
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-elevated)]"
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                  all || some
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'border-[var(--border-subtle)]'
                }`}
              >
                {all ? <Check className="h-3 w-3" /> : some ? <Minus className="h-3 w-3" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{r.label}</span>
              {some && (
                <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                  {r.have} of {total}
                </span>
              )}
            </button>
          );
        })}
        {typed && !exact && (
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium hover:bg-[var(--bg-elevated)]"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {kind === 'tag' ? `New tag “${typed}”` : `New playlist “${typed}”`}
            </span>
          </button>
        )}
        {rows.length === 0 && !typed && (
          <p className="px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
            {kind === 'tag'
              ? 'No tags yet. Type one, like Recital or Sight-reading.'
              : 'No playlists yet. Type a name to make one.'}
          </p>
        )}
      </div>
    </div>
  );
}

/** What a card's buttons reach in the library. Read when they're used, so it's always current. */
interface CardActions {
  longPressProps: (opts: {
    onLongPress: () => void;
    onOptions: () => void;
    onDown?: () => void;
  }) => Record<string, unknown>;
  cardLongPressFiredRef: React.MutableRefObject<boolean>;
  selectRangeTo: (id: string) => void;
  startSelecting: (id?: string) => void;
  toggleSelected: (id: string) => void;
  togglePicker: (id: string) => void;
  setActionSheetScoreId: (id: string | null) => void;
  onOpenScore: (id: string) => void;
  onWarmScore: (score: ScoreRecord) => void;
  onToggleFavorite: (score: ScoreRecord) => void;
  onEditScoreInfo: (score: ScoreRecord) => void;
  onShareScore: (score: ScoreRecord) => void;
  onExportScore: (score: ScoreRecord) => void;
  onRequestDeleteScores: (scores: ScoreRecord[]) => void;
  onToggleScoreInPlaylist: (score: ScoreRecord, playlistId: string) => void;
}

interface ScoreCardProps {
  score: ScoreRecord;
  isSelected: boolean;
  selectMode: boolean;
  hasPlaylists: boolean;
  /** The playlists, only while this card's playlist picker is open. */
  pickerPlaylists: PlaylistRecord[] | null;
  /** What its border and chips say, most important first (services/scoreMarks.ts). */
  marks: string;
  /** In the first screenful: its thumbnail is drawn with the card, not after. */
  eager: boolean;
  actions: React.RefObject<CardActions>;
}

/**
 * One score in the grid. Memoised: the library re-renders for many reasons (the header
 * resizing, the overview appearing, a selection elsewhere) and a large library shouldn't
 * rebuild hundreds of unchanged cards each time.
 */
/** A button in the selection bar: 40 px tall with a mouse, 44 px (Apple's minimum) on touch. */
const BAR_BUTTON =
  'inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium hover:bg-[var(--bg-elevated)] disabled:opacity-35 pointer-coarse:h-11 pointer-coarse:px-3.5 pointer-coarse:text-sm';

/** A button in a playlist's or a tag's chip: a finger can hit it above and below the chip too. */
const LABEL_BUTTON =
  'relative inline-flex touch-manipulation items-center justify-center gap-1.5 select-none [-webkit-touch-callout:none] after:absolute after:inset-x-0 after:-inset-y-3';

/** A tag's chip. On touch it is taller, and with the row's gaps a finger has 44 pt for each. */
const TAG_CHIP =
  'relative inline-flex max-w-48 touch-manipulation items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium select-none [-webkit-touch-callout:none] pointer-coarse:min-h-8 pointer-coarse:px-3 pointer-coarse:text-xs pointer-coarse:after:absolute pointer-coarse:after:-inset-x-[3px] pointer-coarse:after:-inset-y-1.5';
/** Whether every tag shows, or only the ones used most (localStorage). */
const ALL_TAGS_KEY = 'folio-all-tags-shown-v1';

/** Whether a score is in a tab of the library: all, the favorites, or a playlist by its id. */
const isIn = (s: ScoreRecord, collection: 'all' | 'favorites' | string) =>
  collection === 'all' || (collection === 'favorites' ? s.favorite : s.playlistIds.includes(collection));

/** A card's border: the colors of its marks (index.css), or the plain one. */
const markBorder = (marks: string) => {
  if (!marks) return 'border-[var(--border-subtle)]';
  const [first, second] = coloringMarks(marks);
  return `score-mark score-mark-${first}${second ? ` score-mark-two score-mark-and-${second}` : ''}`;
};

/** Says in words or a shape what the border says in color: last opened, or recently played. */
function OpenedChip({ marks }: { marks: string }) {
  if (marks.includes('l')) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--last-opened)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--last-opened-fg)]">
        <BookOpen className="h-2.5 w-2.5" aria-hidden />
        Last opened
      </span>
    );
  }
  if (!marks.includes('r')) return null;
  return (
    <span
      role="img"
      aria-label="Recently played"
      title="Recently played"
      className="inline-flex h-[19px] w-[19px] items-center justify-center rounded-full bg-[var(--recent)] text-[var(--recent-fg)]"
    >
      <Clock className="h-3 w-3" aria-hidden />
    </span>
  );
}

/** The place of a card that isn't built: as tall as one, so the page keeps its height. */
function CardPlace({ id }: { id: string }) {
  return (
    <article
      data-score-id={id}
      aria-hidden
      className="score-card min-h-[var(--score-card-h,280px)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    />
  );
}

interface CardBlockProps {
  scores: ScoreRecord[];
  /** Which of its cards are built, and which of those draw their picture at once: [from, to)
      within the block, both 0 for none. */
  builtFrom: number;
  builtTo: number;
  eagerFrom: number;
  eagerTo: number;
  /** Null when none of its built cards is selected. */
  selectedIds: ReadonlySet<string> | null;
  /** Its last opened and recent scores (openedMarks); null when no built card is one. */
  opened: ReadonlyMap<string, string> | null;
  markFavorites: boolean;
  selectMode: boolean;
  hasPlaylists: boolean;
  /** The score whose playlist picker is open, if it is in this block, and the playlists. */
  pickerId: string | null;
  playlists: PlaylistRecord[] | null;
  actions: React.RefObject<CardActions>;
}

/** Some rows of a big library. Drawn again only when something in it changes. */
const CardBlock = React.memo(
  function CardBlock(p: CardBlockProps) {
    return (
      <div className={`${CARD_GRID} contain-layout`}>
        {p.scores.map((score, i) =>
          i >= p.builtFrom && i < p.builtTo ? (
            <ScoreCard
              key={score.id}
              score={score}
              isSelected={p.selectedIds?.has(score.id) ?? false}
              selectMode={p.selectMode}
              hasPlaylists={p.hasPlaylists}
              pickerPlaylists={p.pickerId === score.id ? p.playlists : null}
              marks={marksOf(p.opened?.get(score.id), p.markFavorites && score.favorite)}
              eager={i >= p.eagerFrom && i < p.eagerTo}
              actions={p.actions}
            />
          ) : (
            // By position: a new order then only renames the places instead of making them anew.
            <CardPlace key={i} id={score.id} />
          ),
        )}
      </div>
    );
  },
  (a, b) =>
    // A new list of the very same scores is no change.
    a.scores.length === b.scores.length &&
    a.scores.every((s, i) => s === b.scores[i]) &&
    (Object.keys(a) as (keyof CardBlockProps)[]).every((k) => k === 'scores' || a[k] === b[k]),
);

const ScoreCard = React.memo(function ScoreCard({
  score,
  isSelected,
  selectMode,
  hasPlaylists,
  pickerPlaylists,
  marks,
  eager,
  actions: a,
}: ScoreCardProps) {
  const pbBpm = bestBpmFor(score);
  // The buttons a mouse uncovers, and the star of a score that isn't a favourite: built once
  // a mouse or the keyboard gets to this card. They are most of a card's elements, a touch
  // screen never shows them, and each is also in the card's "…" menu.
  const [reached, setReached] = useState(false);
  return (
    <article
      key={score.id}
      data-score-id={score.id}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setReached(true);
      }}
      onFocusCapture={() => setReached(true)}
      className={`score-card group relative flex flex-col overflow-hidden rounded-2xl border bg-[var(--bg-surface)] shadow-sm hover:shadow-md ${
        isSelected
          ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]'
          : // While selecting, a colored border means "selected" and nothing else.
            selectMode ? 'border-[var(--border-subtle)]' : markBorder(marks)
      }`}
    >
      <button
        type="button"
        {...a.current.longPressProps({
          // Press and hold: start selecting with this score, or, already selecting,
          // pick everything from the last score you tapped up to this one.
          onLongPress: () => {
            if (selectMode) a.current.selectRangeTo(score.id);
            else a.current.startSelecting(score.id);
          },
          onOptions: () => a.current.setActionSheetScoreId(score.id),
          onDown: () => {
            if (!selectMode) a.current.onWarmScore(score);
          },
        })}
        onPointerEnter={() => {
          if (!selectMode) a.current.onWarmScore(score);
        }}
        onClick={(e) => {
          if (a.current.cardLongPressFiredRef.current) {
            a.current.cardLongPressFiredRef.current = false;
            return;
          }
          if (e.shiftKey) {
            if (selectMode) a.current.selectRangeTo(score.id);
            else a.current.startSelecting(score.id);
          } else if (e.metaKey || e.ctrlKey) {
            if (selectMode) a.current.toggleSelected(score.id);
            else a.current.startSelecting(score.id);
          } else if (selectMode) {
            a.current.toggleSelected(score.id);
          } else {
            lastOpenedFromLibrary = score.id;
            a.current.onOpenScore(score.id);
          }
        }}
        className="flex flex-1 touch-manipulation flex-col text-left select-none [-webkit-touch-callout:none]"
      >
        <div className="relative aspect-[3/4] w-full overflow-hidden bg-[#fbfaf6] p-1.5">
          <div className="h-full w-full overflow-hidden rounded-lg shadow-[0_2px_10px_rgba(0,0,0,0.08)] ring-1 ring-black/5">
            <AnnotatedThumbnail
              scoreId={score.id}
              src={score.thumbnailDataUrl}
              eager={eager}
              alt={`${score.title} first page preview`}
              annotations={score.annotations}
              annotationsVisible={score.annotationsVisible}
            />
          </div>

          <div className="absolute inset-x-2.5 bottom-2.5 flex flex-wrap items-center justify-end gap-1">
            {marks && marks !== 'f' && (
              <span className="mr-auto flex">
                <OpenedChip marks={marks} />
              </span>
            )}
            {pbBpm && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                <Trophy className="h-2.5 w-2.5" />
                {pbBpm}
              </span>
            )}
            {score.pageCount > 0 && (
              <span className="rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-white">
                {pagesLabel(score.pageCount)}
              </span>
            )}
          </div>
        </div>

        <div className={`flex flex-col gap-1 py-2.5 pl-3 ${selectMode ? 'pr-3' : 'pr-10'}`}>
          <h2 className="truncate text-sm font-semibold leading-snug">
            {score.title}
          </h2>
          {(score.composer || score.artist || score.arranger) && (
            <p className="truncate text-xs text-[var(--text-muted)]">
              {[
                score.composer,
                score.artist,
                score.arranger ? `arr. ${score.arranger}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {(score.instrumentation || score.tags.length > 0) && (
            <div className="mt-0.5 flex flex-wrap gap-1">
              {score.instrumentation && (
                <span className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                  {score.instrumentation}
                </span>
              )}
              {score.tags.slice(0, 2).map((t) => (
                <span
                  key={t}
                  className="rounded-md bg-[var(--accent)]/12 px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]"
                >
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>

      {/* Always-reachable iPad/Touch & Desktop "..." actions button in card footer */}
      {!selectMode && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            a.current.setActionSheetScoreId(score.id);
          }}
          title={`Options for ${score.title}`}
          aria-label={`More actions for ${score.title}`}
          className="absolute right-2 bottom-2.5 flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-95"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      )}

      {selectMode ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            a.current.toggleSelected(score.id);
          }}
          aria-label={isSelected ? `Deselect ${score.title}` : `Select ${score.title}`}
          className={`absolute top-2.5 left-2.5 flex h-7 w-7 items-center justify-center rounded-full shadow-md transition-colors ${
            isSelected
              ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
              : 'bg-black/60 text-white ring-2 ring-white/80'
          }`}
        >
          {isSelected && <Check className="h-4 w-4" />}
        </button>
      ) : (score.favorite || reached) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            a.current.onToggleFavorite(score);
          }}
          title={score.favorite ? 'Unfavorite' : 'Favorite'}
          aria-label={
            score.favorite
              ? `Unfavorite ${score.title}`
              : `Favorite ${score.title}`
          }
          className={`absolute top-2.5 left-2.5 flex h-7 w-7 items-center justify-center rounded-full transition-opacity ${
            score.favorite
              ? 'bg-[var(--favorite)] text-[var(--favorite-fg)] opacity-100 shadow-sm'
              : 'bg-black/60 text-white/85 opacity-0 group-hover:opacity-100 focus:opacity-100'
          }`}
        >
          <Star className={`h-3.5 w-3.5 ${score.favorite ? 'fill-current' : ''}`} />
        </button>
      )}

      {selectMode && score.favorite && (
        // While selecting, the favorite button gives way to the check mark, but a favorite
        // still shows as one, so favoriting from the selection bar shows on each card.
        <span
          aria-label="Favorite"
          className="pointer-events-none absolute top-2.5 right-2.5 flex h-7 w-7 items-center justify-center rounded-full bg-[var(--favorite)] text-[var(--favorite-fg)] shadow-md"
        >
          <Star className="h-3.5 w-3.5 fill-current" />
        </span>
      )}

      {!selectMode && reached && (
        // Narrow cards show fewer of these (Share, Download, Playlist go first); every one is
        // also in the card's "…" menu.
        <div className="absolute top-2.5 right-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              a.current.startSelecting(score.id);
            }}
            title="Select (or hold the score)"
            aria-label={`Select ${score.title}`}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85"
          >
            <CheckSquare className="h-3.5 w-3.5" />
          </button>
          {hasPlaylists && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                a.current.togglePicker(score.id);
              }}
              title="Add to Playlist"
              aria-label={`Add ${score.title} to playlist`}
              className="card-tool-3 hidden h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85"
            >
              <ListMusic className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              a.current.onEditScoreInfo(score);
            }}
            title="Details & Tags"
            aria-label={`Edit details for ${score.title}`}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              a.current.onShareScore(score);
            }}
            title="Share Score"
            aria-label={`Share ${score.title}`}
            className="card-tool-1 hidden h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85"
          >
            <Share2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              a.current.onExportScore(score);
            }}
            title="Download PDF"
            aria-label={`Download ${score.title} as PDF`}
            className="card-tool-2 hidden h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black/85"
          >
            <Download className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              a.current.onRequestDeleteScores([score]);
            }}
            title="Delete score"
            aria-label={`Delete ${score.title}`}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-red-600"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {pickerPlaylists && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-11 right-2.5 z-20 flex min-w-36 flex-col gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 shadow-xl"
        >
          <span className="px-1.5 text-[10px] font-semibold text-[var(--text-muted)]">
            Playlists
          </span>
          {pickerPlaylists.map((pl) => {
            const inList = score.playlistIds.includes(pl.id);
            return (
              <button
                key={pl.id}
                type="button"
                onClick={() => a.current.onToggleScoreInPlaylist(score, pl.id)}
                className={`flex items-center justify-between rounded-lg px-2 py-1 text-left text-xs ${
                  inList
                    ? 'bg-[var(--accent)]/15 font-semibold text-[var(--accent)]'
                    : 'hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <span className="truncate">{pl.name}</span>
                {inList && <span>✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </article>
  );
});

export const LibraryView: React.FC<LibraryViewProps> = ({
  scores,
  playlists,
  settings,
  theme,
  serverOnline,
  inboxCount,
  onlineFriendsCount,
  toastMessage,
  onOpenThemes,
  onUpdateSettings,
  onOpenScore,
  onWarmScore,
  onToggleFavorite,
  onEditScoreInfo,
  onShareScore,
  onExportScore,
  onRequestDeleteScores,
  onBulkDownload,
  onBulkShareBundles,
  onBulkFavorite,
  onBulkAddToPlaylist,
  onBulkTag,
  availableTags,
  onCreatePlaylist,
  onDeletePlaylist,
  onCreateTag,
  onRenamePlaylist,
  onRenameTag,
  onToggleScoreInPlaylist,
  onOpenImport,
  onOpenImslp,
  onOpenCloud,
  onOpenBackup,
  onOpenSocial,
  onQuickDropFiles,
}) => {
  const [query, setQuery] = useState(() => savedLibraryView.query);
  // Phones: search opens as a full-width field over the header instead of a cramped box.
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false);
  const [collection, setCollection] = useState<'all' | 'favorites' | string>(
    () => savedLibraryView.collection,
  );
  // In the order they were chosen. A score has to have every one.
  const [selectedTags, setSelectedTags] = useState<string[]>(() => savedLibraryView.tags);
  useEffect(() => {
    savedLibraryView.query = query;
    savedLibraryView.collection = collection;
    savedLibraryView.tags = selectedTags;
  }, [query, collection, selectedTags]);
  // A remembered playlist that has since been deleted (here or on another device)
  useEffect(() => {
    if (
      collection !== 'all' &&
      collection !== 'favorites' &&
      !playlists.some((p) => p.id === collection)
    ) {
      setCollection('all');
    }
  }, [collection, playlists]);
  const [sortBy, setSortBy] = useState<SortKey>(() => {
    try {
      const saved = localStorage.getItem(SORT_KEY);
      if (SORT_KEYS.includes(saved as SortKey)) return saved as SortKey;
      // No sort chosen yet: settle it now, so the next visit (no longer the first) keeps it.
      const start: SortKey = FIRST_VISIT ? 'title' : 'lastOpened';
      localStorage.setItem(SORT_KEY, start);
      return start;
    } catch {
      // Ignore storage errors
    }
    return FIRST_VISIT ? 'title' : 'lastOpened';
  });

  // Which sorts you've flipped (Year newest first, Title Z–A…); each sort remembers its own.
  const [reversedSorts, setReversedSorts] = useState<Set<SortKey>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(SORT_REVERSED_KEY) ?? '[]');
      if (Array.isArray(saved)) {
        return new Set(saved.filter((k): k is SortKey => SORT_KEYS.includes(k as SortKey)));
      }
    } catch {
      // Ignore storage errors and bad JSON
    }
    return new Set();
  });
  const reversed = reversedSorts.has(sortBy);

  const toggleSortDirection = () => {
    setReversedSorts((prev) => {
      const next = new Set(prev);
      if (next.has(sortBy)) next.delete(sortBy);
      else next.add(sortBy);
      try {
        localStorage.setItem(SORT_REVERSED_KEY, JSON.stringify([...next]));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const handleSortChange = (next: SortKey) => {
    setSortBy(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };
  const { dragging, dropProps } = useFileDrop((files) => void onQuickDropFiles(files));
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [playlistPickerScoreId, setPlaylistPickerScoreId] = useState<string | null>(null);
  const [actionSheetScoreId, setActionSheetScoreId] = useState<string | null>(null);
  const actionDialogRef = useRef<HTMLDialogElement | null>(null);
  const cardLongPressRef = useRef<number | null>(null);
  const cardLongPressFiredRef = useRef(false);

  const actionSheetScore = useMemo(
    () => (actionSheetScoreId ? scores.find((s) => s.id === actionSheetScoreId) ?? null : null),
    [actionSheetScoreId, scores],
  );

  useEffect(() => {
    const dialog = actionDialogRef.current;
    if (!dialog) return;
    if (actionSheetScore && !dialog.open) {
      dialog.showModal();
    } else if (!actionSheetScore && dialog.open) {
      dialog.close();
    }
  }, [actionSheetScore]);

  useEffect(() => {
    return () => {
      if (cardLongPressRef.current !== null) {
        window.clearTimeout(cardLongPressRef.current);
      }
    };
  }, []);

  const clearCardLongPress = () => {
    if (cardLongPressRef.current !== null) {
      window.clearTimeout(cardLongPressRef.current);
      cardLongPressRef.current = null;
    }
  };

  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);

  /**
   * Press and hold, with a finger, Pencil, mouse or trackpad. Moving more than a few pixels
   * (a scroll, a drag) cancels it. A right-click opens the options menu instead.
   */
  const longPressProps = ({
    onLongPress,
    onOptions,
    onDown,
  }: {
    onLongPress: () => void;
    onOptions: () => void;
    onDown?: () => void;
  }) => ({
    onPointerDown: (e: React.PointerEvent) => {
      onDown?.();
      if (e.button !== 0) return;
      cardLongPressFiredRef.current = false;
      clearCardLongPress();
      longPressStartRef.current = { x: e.clientX, y: e.clientY };
      cardLongPressRef.current = window.setTimeout(() => {
        cardLongPressRef.current = null;
        cardLongPressFiredRef.current = true;
        onLongPress();
      }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const start = longPressStartRef.current;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
        clearCardLongPress();
      }
    },
    onPointerUp: clearCardLongPress,
    onPointerLeave: clearCardLongPress,
    onPointerCancel: clearCardLongPress,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      // A touch long press can also raise contextmenu; the hold already handled it.
      if (cardLongPressFiredRef.current) return;
      clearCardLongPress();
      onOptions();
    },
    // Without this, a held mouse button turns into dragging the thumbnail image.
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
  });

  // Multi-select state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // The Tag or Playlist menu above the selection bar, and what's typed in it.
  const [bulkMenu, setBulkMenu] = useState<'tag' | 'playlist' | null>(null);
  // The selection bar's height, so the overview rail on the right ends above it even when
  // the bar wraps onto two rows (an iPad held upright).
  const selBarRef = useRef<HTMLDivElement | null>(null);
  const [selBarH, setSelBarH] = useState(0);
  const [bulkMenuInput, setBulkMenuInput] = useState('');
  // The card a range starts from: the last one tapped in Select mode.
  const selectAnchorRef = useRef<string | null>(null);

  // Layout bits the sticky bars and the overview map need.
  const rootRef = useRef<HTMLDivElement | null>(null);
  // A score is open over the library: it isn't drawn, so nothing here measures, observes or
  // takes keys until it's back; each effect below that does measures again on the way back.
  const covered = useContext(LibraryCoveredContext);
  // The search box shows each letter at once; the grid follows as soon as it's built, and a
  // letter typed meanwhile starts the grid over instead of waiting behind it.
  const listQuery = useDeferredValue(query);
  // While searching, the results come first: on an iPad the keyboard covers the bottom half
  // of the screen, and the recently played shelf above them pushed every match under it.
  // Taken from the grid's own copy of the search, so the shelf goes in the same frame the
  // results arrive.
  const searching = listQuery.trim() !== '';
  const wasSearchingRef = useRef(searching);
  const headerRef = useRef<HTMLElement | null>(null);
  /** The box the library scrolls in, under the header (services/libraryScroll.ts). */
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const started = searching && !wasSearchingRef.current;
    wasSearchingRef.current = searching;
    // Starting a search from further down the library: back to the top, where the first
    // matches are, just under the header. Not while a score covers the library.
    if (started && !covered) scrollRef.current?.scrollTo(0, 0);
  }, [searching, covered]);
  const stickyBarRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [topInset, setTopInset] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  // Where the Select / sort bar sits once it has been scrolled far past its place (see below).
  const barSlotRef = useRef<HTMLDivElement | null>(null);
  const [barFixed, setBarFixed] = useState<{ left: number; width: number; height: number } | null>(
    null,
  );
  // Whether the overview map shows: null until it has measured the grid.
  const [overviewVisible, setOverviewVisible] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    if (covered) return;
    const header = headerRef.current;
    const bar = stickyBarRef.current;
    if (!header) return;
    const update = () => {
      const h = header.offsetHeight;
      setHeaderHeight(h);
      setTopInset(h + (bar?.offsetHeight ?? 0));
      // The overview map stands beside the scrollbar, where there is one.
      const scroller = scrollRef.current;
      if (scroller)
        rootRef.current?.style.setProperty('--library-scrollbar', `${scroller.offsetWidth - scroller.clientWidth}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(header);
    if (bar) ro.observe(bar);
    return () => ro.disconnect();
  }, [scores.length > 0, covered]);

  // The arrow keys, Space, Page Up/Down, Home and End scroll the library, as they would a page:
  // with nothing else focused, the box that scrolls gets them.
  useEffect(() => {
    if (covered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement !== document.body || document.querySelector('dialog[open]')) return;
      if (/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(e.key)) scrollRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [covered]);

  // The header is outside the box that scrolls, so nothing can take it off the screen. The
  // Select / sort bar sits below the recently played shelf, so near the top it is sticky
  // (scrolling up to its place and away from it). But Safari on iPad works out whether a sticky
  // bar is on screen from where it would sit unstuck, and in a fast swipe far from the top it can
  // briefly drop its picture. So once its place is a screen and a half above, it turns fixed, in
  // the very spot where it was stuck: the switch doesn't show, and a placeholder keeps its room.
  useEffect(() => {
    if (covered) return;
    const slot = barSlotRef.current;
    const bar = stickyBarRef.current;
    if (!slot || !bar) return;
    let fixed = false;
    const place = () => {
      if (!fixed) {
        setBarFixed(null);
        return;
      }
      const r = slot.getBoundingClientRect();
      const next = { left: r.left, width: r.width, height: bar.offsetHeight };
      setBarFixed((prev) =>
        prev && prev.left === next.left && prev.width === next.width && prev.height === next.height
          ? prev
          : next,
      );
    };
    const io = new IntersectionObserver(
      ([entry]) => {
        const next = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        if (next !== fixed) {
          fixed = next;
          place();
        }
      },
      { root: scrollRef.current, rootMargin: '150% 0px 0px 0px' },
    );
    io.observe(slot);
    const onResize = () => {
      if (fixed) place();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(slot);
    ro.observe(bar);
    window.addEventListener('resize', onResize);
    return () => {
      io.disconnect();
      ro.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [scores.length > 0, covered]);

  // Come back to the same spot in the library after reading a score. A score opens over the
  // library (covered) or, the first time, before it was built: either way the spot is saved
  // on the way out and put back on the way in, around the score just read if it moved.
  const restoreScrollRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (covered) return;
    const root = rootRef.current;
    const scroller = scrollRef.current;
    const memory = savedLibraryScroll;
    let stop = () => {};
    // Until the page has settled, leaving keeps the spot we were putting back.
    let settling = false;
    if (root && scroller && memory && memory.y > 0) {
      settling = true;
      const candidates = memory.anchors.filter((a) => a.id !== lastOpenedFromLibrary);
      if (candidates.length === 0) candidates.push(...memory.anchors);
      const findAnchor = () => {
        for (const a of candidates) {
          const el = root.querySelector<HTMLElement>(`[data-score-id="${CSS.escape(a.id)}"]`);
          if (el) return { el, top: a.top };
        }
        return null;
      };
      // Where this put the page, to tell its own scrolling from the person's.
      let placedY = scroller.scrollTop;
      // Line the card up again whenever the page around it settles: cards above it get
      // their real height as they come into view, and the list may be reloaded.
      // When the page last changed around the card, to tell when it has settled.
      const startedAt = performance.now();
      let changedAt = startedAt;
      const apply = () => {
        changedAt = performance.now();
        const anchor = findAnchor();
        if (!anchor) {
          if (Math.abs(scroller.scrollTop - memory.y) > 1) scroller.scrollTop = memory.y;
        } else {
          const delta = anchor.el.getBoundingClientRect().top - anchor.top;
          if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
        }
        placedY = scroller.scrollTop;
      };
      // A scroll nobody asked for is the browser's own, and it's undone on the next frame.
      // Leaving fullscreen or the toolbars resizing can move it. Those used to end the
      // restore and leave the library wherever Safari put it. Only a touch, wheel, click or key
      // (below) hands the page back. A scrollbar drag sends none of those, so a page that
      // keeps moving after several corrections is someone scrolling it: let it go.
      let frame = 0;
      let corrections = 0;
      const applySoon = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          apply();
        });
      };
      const onScroll = () => {
        if (Math.abs(scroller.scrollTop - placedY) <= 2) return;
        if (++corrections > 6) stop();
        else applySoon();
      };
      apply();
      // The first frames too: Safari may not have taken the scroll until the page is drawn.
      applySoon();
      const ro = new ResizeObserver(apply);
      ro.observe(root);
      restoreScrollRef.current = apply;
      // Hand the page back as soon as the person scrolls, or once it has settled.
      const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
      const moves = ['resize', 'fullscreenchange', 'webkitfullscreenchange'] as const;
      // Settled: nothing built or moved for 1.5 s (at least 3 s in all). Cards keep being
      // built for a while after coming back, and each can be a little taller or shorter
      // than the stand-in it replaces; Safari doesn't hold the page still for that itself.
      let timer = 0;
      const check = () => {
        const now = performance.now();
        if ((now - startedAt > 3000 && now - changedAt > 1500) || now - startedAt > 15_000) stop();
        else timer = window.setTimeout(check, 500);
      };
      timer = window.setTimeout(check, 3000);
      scroller.addEventListener('scroll', onScroll, { passive: true });
      moves.forEach((t) => window.addEventListener(t, applySoon));
      stop = () => {
        settling = false;
        ro.disconnect();
        window.clearTimeout(timer);
        cancelAnimationFrame(frame);
        scroller.removeEventListener('scroll', onScroll);
        moves.forEach((t) => window.removeEventListener(t, applySoon));
        events.forEach((t) => window.removeEventListener(t, stop, true));
        restoreScrollRef.current = null;
      };
      events.forEach((t) => window.addEventListener(t, stop, { capture: true, passive: true }));
    }
    return () => {
      const unsettled = settling;
      stop();
      if (unsettled) return;
      // Leaving the library (to read a score): remember the cards in view, top to bottom.
      const anchors: { id: string; top: number }[] = [];
      const inset =
        (headerRef.current?.offsetHeight ?? 0) + (stickyBarRef.current?.offsetHeight ?? 0);
      const cards = root?.querySelectorAll<HTMLElement>('[data-score-id]') ?? [];
      for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (rect.top >= window.innerHeight) break;
        if (rect.bottom > inset + 1 && card.dataset.scoreId) {
          anchors.push({ id: card.dataset.scoreId, top: rect.top });
          if (anchors.length >= 24) break;
        }
      }
      savedLibraryScroll = { y: scroller?.scrollTop ?? 0, anchors };
    };
  }, [covered]);

  const recentScores = useMemo(() => {
    if (settings.recentLimit <= 0) return [];
    // Never opened here (e.g. scores a friend sent) isn't "played".
    return scores
      .filter((s) => s.lastOpenedAt > 0)
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, settings.recentLimit);
  }, [scores, settings.recentLimit]);

  // What the cards and the overview mark. Each can be switched off in the Themes window. The
  // maps only change when a different score is marked, so saving a score redraws one card.
  const lastOpened = useMemo(() => lastOpenedScoreId(scores), [scores]);
  const recentKey = recentScores.map((s) => s.id).join('\n');
  const overviewMarks = useMemo(
    () => openedMarks(lastOpened, recentKey ? recentKey.split('\n') : []),
    [lastOpened, recentKey],
  );
  const { markFavorites, markRecent, markLastOpened, markOverview } = settings;
  const cardMarks = useMemo(
    () =>
      openedMarks(markLastOpened ? lastOpened : null, markRecent && recentKey ? recentKey.split('\n') : []),
    [lastOpened, recentKey, markLastOpened, markRecent],
  );
  const cardMarksOf = (s: ScoreRecord) => marksOf(cardMarks.get(s.id), markFavorites && s.favorite);

  // Recently Played, on every screen: as few rows as the width allows, and rows of even length
  // (8 → 4 + 4, not 7 + 1). Every recent score is in view; none hides off to the side.
  const recentRowRef = useRef<HTMLDivElement | null>(null);
  const [recentRowWidth, setRecentRowWidth] = useState(0);
  useLayoutEffect(() => {
    const el = recentRowRef.current;
    if (!el) return;
    const measure = () => setRecentRowWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // Again when the shelf comes back after a search: it's a new element then.
  }, [recentScores.length > 0, searching]);
  const recentColumns = useMemo(() => {
    const n = recentScores.length;
    if (n === 0 || recentRowWidth <= 0) return Math.max(1, n);
    const gap = 14;
    const maxCols = Math.max(1, Math.floor((recentRowWidth + gap) / (92 + gap)));
    const rows = Math.ceil(n / maxCols);
    return Math.ceil(n / rows);
  }, [recentScores.length, recentRowWidth]);

  // Tags in use, most used first.
  const allTags = useMemo(() => countTags(scores), [scores]);

  // A tag that no score carries any more (untagged, deleted) stops filtering, in the same
  // render: an empty view even for a moment would also empty the selection.
  const activeTags = useMemo(() => {
    if (selectedTags.length === 0) return selectedTags;
    const known = new Set(allTags.map((t) => tagKey(t.tag)));
    const still = selectedTags.filter((t) => known.has(tagKey(t)));
    return still.length === selectedTags.length ? selectedTags : still;
  }, [selectedTags, allTags]);
  useEffect(() => {
    if (activeTags !== selectedTags) setSelectedTags(activeTags);
  }, [selectedTags, activeTags]);

  // The other tags still worth choosing: those on the scores that the tab and the chosen tags
  // leave, with how many of them have each. So no choice leads to an empty library.
  const moreTags = useMemo(() => {
    const keys = activeTags.map(tagKey);
    const left = countTags(scores.filter((s) => isIn(s, collection) && hasEveryTag(s, keys)));
    const counts = new Map(left.map((t) => [tagKey(t.tag), t.count]));
    return allTags
      .filter((t) => !keys.includes(tagKey(t.tag)) && counts.has(tagKey(t.tag)))
      .map((t) => ({ tag: t.tag, count: counts.get(tagKey(t.tag))! }));
  }, [scores, allTags, activeTags, collection]);

  // All in view, in rows, from A to Z. With many tags, only those used most until asked for all.
  const [everyTag, setEveryTag] = useState(() => localStorage.getItem(ALL_TAGS_KEY) === '1');
  const fewTags = window.innerWidth < 640 ? 6 : 12;
  const shownTags = useMemo(() => {
    // Hiding only one or two behind a button would help nobody.
    const some = everyTag || moreTags.length <= fewTags + 2 ? moreTags : moreTags.slice(0, fewTags);
    return [...some].sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base', numeric: true }));
  }, [moreTags, everyTag, fewTags]);
  const showEveryTag = (on: boolean) => {
    setEveryTag(on);
    try {
      localStorage.setItem(ALL_TAGS_KEY, on ? '1' : '0');
    } catch {
      // Private window: it lasts for this visit.
    }
  };

  const tagLabel = (tag: string): LibraryLabel => ({
    kind: 'tag',
    id: tag.toLowerCase(),
    name: tag,
    count: allTags.find((t) => tagKey(t.tag) === tagKey(tag))?.count ?? 0,
  });

  // Searchable text per score, worked out on the first search rather than on every
  // keystroke (and not at all while the library opens).
  const searchTextRef = useRef<{ scores: ScoreRecord[]; map: Map<string, string> } | null>(null);
  const getSearchText = (all: ScoreRecord[]) => {
    if (searchTextRef.current?.scores !== all) {
      const map = new Map<string, string>();
      for (const s of all) map.set(s.id, scoreSearchText(s));
      searchTextRef.current = { scores: all, map };
    }
    return searchTextRef.current.map;
  };

  // Who wrote each score, for the Composer sort: by surname, with "J.S. Bach" and
  // "Johann Sebastian Bach" as one person. Worked out over the whole library so a
  // heading reads the same whatever is filtered.
  const composerGroups = useMemo(
    () => (sortBy === 'composer' ? groupComposers(scores) : null),
    [scores, sortBy],
  );

  const filtered = useMemo(() => {
    const q = normalizeForSearch(listQuery.trim());
    const found = makeScoreSearch(q);
    const searchText = q ? getSearchText(scores) : null;
    const tagKeys = activeTags.map(tagKey);
    const list = scores.filter((s) => {
      if (!isIn(s, collection) || !hasEveryTag(s, tagKeys)) return false;
      if (!q) return true;
      return found(s, searchText?.get(s.id) ?? '');
    });

    // Worked out once per score, not on every comparison
    const years =
      sortBy === 'year' ? new Map(list.map((s) => [s.id, yearOf(s)])) : null;

    // dir flips the order; scores missing what's sorted on (no composer, no year) stay
    // last either way, and ties fall back to the title.
    const dir = reversed ? -1 : 1;
    const byTitle = (a: ScoreRecord, b: ScoreRecord) => titleOrder().compare(a.title, b.title);
    const unknownLast = (aMissing: boolean, bMissing: boolean) =>
      aMissing === bMissing ? 0 : aMissing ? 1 : -1;

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'dateAdded':
          return dir * (b.addedAt - a.addedAt) || byTitle(a, b);
        case 'title':
          return dir * byTitle(a, b);
        case 'composer': {
          // By surname; the key keeps one person's scores together even when two
          // people would sort the same.
          const ga = composerGroups!.get(a.id)!;
          const gb = composerGroups!.get(b.id)!;
          return (
            unknownLast(!ga.key, !gb.key) ||
            dir * ga.sortKey.localeCompare(gb.sortKey) ||
            dir * (ga.key < gb.key ? -1 : ga.key > gb.key ? 1 : 0) ||
            dir * byTitle(a, b)
          );
        }
        case 'year': {
          const ya = years!.get(a.id)!;
          const yb = years!.get(b.id)!;
          return unknownLast(ya === null, yb === null) || dir * (ya! - yb!) || byTitle(a, b);
        }
        case 'pages':
          return (
            unknownLast(a.pageCount <= 0, b.pageCount <= 0) ||
            dir * (a.pageCount - b.pageCount) ||
            byTitle(a, b)
          );
        default:
          return dir * (b.lastOpenedAt - a.lastOpenedAt) || byTitle(a, b);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getSearchText is a cache over `scores`
  }, [scores, collection, activeTags, listQuery, sortBy, reversed, composerGroups]);

  // Sorted by composer, the grid is split into a section per composer.
  const sortGroups = useMemo(() => {
    if (sortBy !== 'composer' || !composerGroups) return null;
    const groups = new Map<string, { key: string; label: string; scores: ScoreRecord[] }>();
    for (const s of filtered) {
      const { key, label } = composerGroups.get(s.id)!;
      const existing = groups.get(key);
      if (existing) existing.scores.push(s);
      else groups.set(key, { key, label, scores: [s] });
    }
    return [...groups.values()];
  }, [filtered, sortBy, composerGroups]);

  // Room for the overview map from the first frame when the library is plainly long enough
  // to have one, so the grid doesn't narrow (and every card move) once it appears.
  const railRoom = overviewVisible ?? filtered.length > FIRST_CARDS * 2;

  // Up to KEEP_ALL_CARDS scores, every card is built (a screenful first, then the rest a
  // chunk at a time between frames) and stays built. A bigger library builds only the cards
  // around the screen (see nearRange), so its page, memory and battery use stay those of a
  // small one however many scores it holds.
  const keepAll = filtered.length <= KEEP_ALL_CARDS;
  // Coming back from a score: where in the grid the card we line up on sits (-1: not
  // coming back). The first frame then builds only the screen you return to (see nearRange),
  // and the cards at the top of the library follow a chunk at a time like the rest.
  const [returnAt] = useState(() => {
    const memory = savedLibraryScroll;
    if (!memory || memory.y <= 0) return -1;
    const order = sortGroups ? sortGroups.flatMap((g) => g.scores) : filtered;
    for (const a of memory.anchors) {
      // With "Last Opened" the score just read has moved to the front.
      if (a.id === lastOpenedFromLibrary) continue;
      const at = order.findIndex((s) => s.id === a.id);
      if (at >= 0) return at;
    }
    return -1;
  });
  const [mountedCards, setMountedCards] = useState(returnAt >= 0 ? 0 : FIRST_CARDS);
  // The overview map's little thumbnails wait until the cards have painted: the map is
  // for moving around, so it never holds up the first look at the library.
  const [railReady, setRailReady] = useState(false);
  const allCardsBuilt = !keepAll || mountedCards >= filtered.length;
  useEffect(() => {
    if (railReady || !allCardsBuilt) return;
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(() => setRailReady(true), { timeout: 1000 });
      return () => cancelIdleCallback(id);
    }
    const timer = window.setTimeout(() => setRailReady(true), 50);
    return () => window.clearTimeout(timer);
  }, [railReady, allCardsBuilt]);
  // Cards built in the last frame stay built; when a search or filter brings back many
  // that aren't, they fill in the same way as at the start (clearing a search over a
  // big library would otherwise build hundreds of cards in one go).
  const builtIdsRef = useRef<Set<string>>(new Set());
  const [mountedFor, setMountedFor] = useState(filtered);
  // Composer headings put the cards in other grids, so each is built anew: a screenful now
  // and the rest as at the start, not all of them in the frame that shows the new order.
  const grouped = sortGroups !== null;
  const [mountedGrouped, setMountedGrouped] = useState(grouped);
  if (mountedGrouped !== grouped) {
    setMountedGrouped(grouped);
    setMountedCards(FIRST_CARDS);
    builtIdsRef.current = new Set();
  }
  if (mountedFor !== filtered) {
    setMountedFor(filtered);
    let unbuilt = 0;
    for (const s of filtered) if (!builtIdsRef.current.has(s.id)) unbuilt++;
    if (unbuilt > FIRST_CARDS) setMountedCards(FIRST_CARDS);
  }
  useEffect(() => {
    if (!keepAll || mountedCards >= filtered.length) return;
    // Once the cards already built have their pictures (the reads the cards started, joined
    // here; at most PICTURE_WAIT), and the next frame has painted, so each chunk shows
    // before the next begins and the first screen's pictures never wait behind the rest.
    let live = true;
    let frame = 0;
    let timer = 0;
    const next = () => {
      if (!live || frame) return;
      frame = requestAnimationFrame(() => {
        timer = window.setTimeout(() => setMountedCards((n) => n + CARD_CHUNK));
      });
    };
    void Promise.all(filtered.slice(0, mountedCards).map((s) => loadThumbnail(s.id))).then(next, next);
    const cap = window.setTimeout(next, PICTURE_WAIT);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      window.clearTimeout(cap);
    };
    // `filtered` too: a new list can set the count back to the very number last drawn,
    // which alone wouldn't start the next chunk.
  }, [keepAll, mountedCards, filtered]);

  // The cards around the screen, by their place in the grid, are always built: whatever
  // you scroll or jump to (on the overview map) is filled in before it's painted. Coming
  // back from a score, it starts as the stretch around the card we return to, so that can
  // be lined up from the first frame.
  // Coming back, it is just that screen and a row either side: building the 60-odd cards
  // around it as well held up the first frame by tens of milliseconds (more on an iPad), for
  // cards nobody could see yet. They are added just after it paints, without holding up
  // the frames after it either (see the 'soon' effect below).
  const [nearRange, setNearRange] = useState<NearRange>(() => {
    if (returnAt < 0) return [0, FIRST_CARDS];
    const cols = screenColumns();
    return [Math.max(0, returnAt - cols), returnAt + FIRST_CARDS + cols];
  });
  // The cards on screen as you come back load their pictures at once: lazily, they showed
  // blank paper for a moment before the picture.
  const eagerFrom = returnAt < 0 ? 0 : nearRange[0];
  const eagerTo = returnAt < 0 ? FIRST_CARDS : eagerFrom + FIRST_CARDS + 2 * screenColumns();
  const nearRangeRef = useRef(nearRange);
  nearRangeRef.current = nearRange;
  /**
   * Where the near range should be now, or null to keep it: 'visible' only when cards on
   * screen aren't built (they must be, before this frame paints), 'soon' also when the
   * built stretch reaches less than half a screen past the edges.
   */
  const nextNearRange = useCallback((need: 'visible' | 'soon'): NearRange | null => {
    const grid = gridRef.current;
    // Not laid out (hidden): nothing is on screen to fill in.
    if (!grid || grid.getClientRects().length === 0) return null;
    const slots = grid.querySelectorAll<HTMLElement>('[data-score-id]');
    const n = slots.length;
    if (n === 0) return null;
    const vh = window.innerHeight;
    // Cards run top to bottom in page order, so a binary search finds the first card
    // reaching below a line, and the first starting below one.
    const firstEndingBelow = (y: number) => {
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (slots[mid].getBoundingClientRect().bottom <= y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const firstStartingBelow = (y: number) => {
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (slots[mid].getBoundingClientRect().top < y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const [from, to] = nearRangeRef.current;
    const margin = need === 'visible' ? 0 : vh / 2;
    if (from <= firstEndingBelow(-margin) && to >= firstStartingBelow(vh + margin)) return null;
    // A screen and a half each way, so it's redone about once a screen of scrolling.
    let next: NearRange = [firstEndingBelow(-1.5 * vh), firstStartingBelow(2.5 * vh)];
    if (need === 'visible') {
      // In the frame that needs them: the screen itself, a little over, and what is built
      // already. The rest follows between frames ('soon'). Building all four screens at once
      // is what held up a fast scroll.
      const a = KEEPS_PLACE ? firstEndingBelow(-0.25 * vh) : next[0];
      const b = firstStartingBelow(1.25 * vh);
      const [keepFrom, keepTo] = [Math.max(from, next[0]), Math.min(to, next[1])];
      next = keepFrom < keepTo && keepFrom <= b && keepTo >= a ? [Math.min(a, keepFrom), Math.max(b, keepTo)] : [a, b];
    }
    return next[0] === from && next[1] === to ? null : next;
  }, []);
  // After every change while coming back (the list reloading, cards being built around the
  // screen), line the remembered card up again before it paints. Watching the library's size
  // alone missed changes that left it the same height: a row above growing as another shrank
  // moved the screen by a few pixels.
  useLayoutEffect(() => {
    restoreScrollRef.current?.();
  });

  // After every change to the page (and after lining it up again, above): cards on screen
  // are filled in before it paints, the ones around it just after.
  // Not while a score covers the library: measuring it then would lay out the whole hidden
  // library just as the score opens.
  useLayoutEffect(() => {
    if (covered) return;
    const next = nextNearRange('visible');
    if (next) setNearRange(next);
  });
  // Grown a chunk at a time, each as a transition: React builds them between frames and
  // a chunk goes on the page in a few milliseconds, where the whole stretch at once (60-odd
  // cards just after coming back) held up a frame or two. Cards that reach the screen
  // before they're built are built at once, before that frame paints (the layout effect
  // above, and onScroll). Shrinking happens in one go: taking cards off is cheap.
  const nearTargetRef = useRef<NearRange | null>(null);
  useEffect(() => {
    if (covered) return;
    const next = nextNearRange('soon');
    if (next) nearTargetRef.current = next;
    const target = nearTargetRef.current;
    if (!target) return;
    const [from, to] = nearRangeRef.current;
    const half = CARD_CHUNK / 2;
    const step: NearRange = [
      target[0] < from ? Math.max(target[0], from - half) : target[0],
      target[1] > to ? Math.min(target[1], to + half) : target[1],
    ];
    if (step[0] === target[0] && step[1] === target[1]) nearTargetRef.current = null;
    if (step[0] !== from || step[1] !== to) startTransition(() => setNearRange(step));
  });
  useEffect(() => {
    if (covered) return;
    let frame = 0;
    // With a mouse, the pointer stays put while cards scroll under it, so every card that
    // passes it would turn hovered: repainted, its buttons faded in, its score warmed. In a
    // fast scroll that is many cards a second of drawing that no one sees (on a PC that
    // draws without a graphics chip, enough that parts of the screen show black for a
    // moment). So while the page moves, the cards ignore the pointer; 150 ms after the
    // last scroll they take it back. Touch screens have no hover and are left alone.
    const mouse = window.matchMedia('(hover: hover)');
    let lastScroll = 0;
    let calm = 0;
    const settle = () => {
      const wait = 150 - (performance.now() - lastScroll);
      if (wait > 0) {
        calm = window.setTimeout(settle, wait);
        return;
      }
      calm = 0;
      gridRef.current?.style.removeProperty('pointer-events');
    };
    const onScroll = () => {
      if (mouse.matches) {
        lastScroll = performance.now();
        if (!calm) {
          gridRef.current?.style.setProperty('pointer-events', 'none');
          calm = window.setTimeout(settle, 150);
        }
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const urgent = nextNearRange('visible');
        if (urgent) {
          // In this frame, so a fast scroll never shows empty cards.
          flushSync(() => setNearRange(urgent));
        } else {
          const next = nextNearRange('soon');
          if (next) setNearRange(next);
        }
      });
    };
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      scroller?.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
      if (calm) clearTimeout(calm);
      gridRef.current?.style.removeProperty('pointer-events');
    };
  }, [nextNearRange, covered]);

  // Off-screen cards hold the space of a real card, so the page doesn't change height
  // as you scroll and they fill in. Measured from a card that is on screen.
  useLayoutEffect(() => {
    if (covered) return;
    const root = rootRef.current;
    const grid = gridRef.current;
    if (!root || !grid) return;
    const measure = () => {
      for (const card of root.querySelectorAll<HTMLElement>('[data-score-id]')) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= 0) continue;
        if (rect.top >= window.innerHeight) break;
        // Not drawn yet: it's still standing in at the guessed height.
        const inner = card.firstElementChild as HTMLElement | null;
        if (!inner) continue; // a card that isn't built yet
        if (inner.checkVisibility && !inner.checkVisibility({ contentVisibilityAuto: true })) {
          continue;
        }
        // The placeholder height is inside the border, so measure inside it too.
        const h = card.clientHeight;
        const w = card.clientWidth;
        // Only when it changed: every card's place depends on it.
        if (h > 0 && root.style.getPropertyValue('--score-card-h') !== `${h}px`) {
          savedCardHeight = `${h}px`;
          root.style.setProperty('--score-card-h', savedCardHeight);
          try {
            localStorage.setItem(CARD_HEIGHT_KEY, `${window.innerWidth}:${savedCardHeight}`);
          } catch {
            // Storage is off: measured again next time
          }
        }
        // How many of the extra hover buttons a card has room for (index.css). Asked once here
        // for all of them: each card working it out by itself (a container query) was most of
        // the work of scrolling a big library.
        const room = w >= 242 ? '3' : w >= 210 ? '2' : w >= 178 ? '1' : '0';
        if (root.dataset.cardRoom !== room) root.dataset.cardRoom = room;
        return;
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => ro.disconnect();
    // Grouped and ungrouped sorts lay the cards out in different grid elements.
  }, [filtered.length > 0, sortGroups !== null, keepAll, covered]);

  const selectedScores = useMemo(
    () => scores.filter((s) => selectedIds.has(s.id)),
    [scores, selectedIds],
  );
  const allSelectedFavorite = selectedScores.length > 0 && selectedScores.every((s) => s.favorite);
  useLayoutEffect(() => {
    const bar = selBarRef.current;
    if (!bar) return;
    const measure = () => setSelBarH(bar.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [selectMode]);

  const toggleSelected = (id: string) => {
    selectAnchorRef.current = id;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** Selects every score between the last one tapped and this one, in on-screen order. */
  const selectRangeTo = (id: string) => {
    const anchor = selectAnchorRef.current;
    const from = anchor ? filtered.findIndex((s) => s.id === anchor) : -1;
    const to = filtered.findIndex((s) => s.id === id);
    if (from < 0 || to < 0) {
      toggleSelected(id);
      return;
    }
    const [a, b] = from < to ? [from, to] : [to, from];
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (let i = a; i <= b; i++) next.add(filtered[i].id);
      return next;
    });
    selectAnchorRef.current = id;
  };

  // A mouse or trackpad can Shift-click; a finger or Pencil holds instead. Follows the
  // input actually used last (an iPad can gain a trackpad, a laptop can have a touchscreen).
  const lastPointerRef = useRef<string>(
    typeof window !== 'undefined' && window.matchMedia('(hover: hover)').matches ? 'mouse' : 'touch',
  );
  useEffect(() => {
    const note = (e: PointerEvent) => {
      lastPointerRef.current = e.pointerType || 'mouse';
    };
    window.addEventListener('pointerdown', note, { capture: true, passive: true });
    return () => window.removeEventListener('pointerdown', note, { capture: true });
  }, []);

  /** Starts Select mode right where you are, with this score already picked. */
  const startSelecting = (id?: string) => {
    setSelectMode(true);
    setPlaylistPickerScoreId(null);
    if (id) {
      selectAnchorRef.current = id;
      setSelectedIds(new Set([id]));
    }
  };

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setBulkMenu(null);
    selectAnchorRef.current = null;
  }, []);

  // Keyboard shortcuts: / to search, Esc to stop selecting, Cmd/Ctrl+A to select all.
  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const typing = isTypingTarget(e.target);
      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'Escape' && bulkMenu) {
        // Esc closes an open Tag/Playlist menu before it ends Select mode
        e.preventDefault();
        setBulkMenu(null);
      } else if (e.key === 'Escape' && selectMode) {
        e.preventDefault();
        exitSelectMode();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'a' &&
        selectMode &&
        !typing
      ) {
        e.preventDefault();
        setSelectedIds(new Set(filtered.map((s) => s.id)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode, filtered, exitSelectMode, bulkMenu, covered]);

  // Scores that drop out of view (search, filters) drop out of the selection too, so an
  // action never touches something you can't see.
  useEffect(() => {
    if (!selectMode) return;
    const visible = new Set(filtered.map((s) => s.id));
    setSelectedIds((prev) => {
      const kept = [...prev].filter((id) => visible.has(id));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [filtered, selectMode]);

  // Group headings for the overview map: letters, composers or months, by sort.
  const overviewItems = useMemo<OverviewItem[]>(() => {
    let prev = '';
    return filtered.map((s) => {
      let group: string;
      if (sortBy === 'title') {
        group = titleLetter(s.title);
      } else if (sortBy === 'composer') {
        group = composerGroups?.get(s.id)?.surname ?? UNKNOWN_COMPOSER;
      } else if (sortBy === 'year') {
        group = decadeLabel(yearOf(s));
      } else if (sortBy === 'pages') {
        group = lengthBucket(s.pageCount);
      } else if (sortBy === 'dateAdded') {
        group = monthLabel(s.addedAt);
      } else {
        group = monthLabel(s.lastOpenedAt);
      }
      const landmark = group.toLowerCase() !== prev.toLowerCase() ? group : undefined;
      prev = group;
      return {
        id: s.id,
        title: s.title,
        selected: selectedIds.has(s.id),
        favorite: s.favorite,
        marks: markOverview ? marksOf(overviewMarks.get(s.id), s.favorite) : '',
        landmark,
      };
    });
  }, [filtered, sortBy, selectedIds, composerGroups, overviewMarks, markOverview]);
  // The shelf above the grid is on the map too, while it shows.
  const overviewRecents = useMemo<OverviewRecent[]>(
    () =>
      searching
        ? []
        : recentScores.map(({ id, title, favorite }) => ({
            id,
            title,
            favorite,
            marks: shelfMarks(markOverview && favorite),
          })),
    [recentScores, searching, markOverview],
  );

  // The playlist or tag being renamed. Its chip opens it by its pencil, a right-click or a hold.
  const [editingLabel, setEditingLabel] = useState<LibraryLabel | null>(null);
  // The window with all of them: which list it shows, and the one its bin was pressed for.
  const [managing, setManaging] = useState<LibraryLabel['kind'] | null>(null);
  const [labelToDelete, setLabelToDelete] = useState<LibraryLabel | null>(null);
  const [managedTags, managedPlaylists] = useMemo((): [LibraryLabel[], LibraryLabel[]] => {
    if (!managing) return [[], []];
    const onScores = new Map(allTags.map((t) => [tagKey(t.tag), t.count]));
    const inPlaylist = new Map<string, number>();
    for (const s of scores) for (const id of s.playlistIds) inPlaylist.set(id, (inPlaylist.get(id) ?? 0) + 1);
    return [
      availableTags.map((name) => ({ kind: 'tag', id: tagKey(name), name, count: onScores.get(tagKey(name)) ?? 0 })),
      playlists.map(({ id, name }) => ({ kind: 'playlist', id, name, count: inPlaylist.get(id) ?? 0 })),
    ];
  }, [managing, allTags, availableTags, playlists, scores]);
  const chipProps = (label: LibraryLabel, choose: () => void) => ({
    ...longPressProps({
      onLongPress: () => setEditingLabel(label),
      onOptions: () => setEditingLabel(label),
    }),
    onClick: () => {
      if (cardLongPressFiredRef.current) cardLongPressFiredRef.current = false;
      else choose();
    },
  });
  // A playlist just chosen is brought into view, if its row runs past the edge.
  const chosen = useRef({ collection, activeTags });
  useEffect(() => {
    const was = chosen.current;
    chosen.current = { collection, activeTags };
    if (was.collection === collection && was.activeTags === activeTags) return;
    for (const chip of rootRef.current?.querySelectorAll('[data-chosen-label]') ?? []) {
      chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [collection, activeTags]);
  const renameLabel = (label: LibraryLabel, name: string) => {
    if (label.kind === 'playlist') {
      const id = onRenamePlaylist(label.id, name);
      if (collection === label.id) setCollection(id);
    } else {
      const tag = onRenameTag(label.name, name);
      setSelectedTags((chosen) => renameChosen(chosen, label.name, tag));
    }
  };
  const deleteLabel = (label: LibraryLabel) => {
    if (label.kind === 'playlist') {
      if (collection === label.id) setCollection('all');
      void onDeletePlaylist(label.id);
    } else {
      onRenameTag(label.name, null);
    }
  };

  /** After the last tag: the one place to add, rename and delete them. */
  const editTags = (
    <button
      type="button"
      onClick={() => setManaging('tag')}
      title="Add, rename or delete tags and playlists"
      aria-label="Edit tags and playlists"
      className={`${TAG_CHIP} justify-center pointer-coarse:min-w-11 bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]`}
    >
      <Pencil className="h-3 w-3" aria-hidden /> <span className="max-sm:hidden">Edit</span>
    </button>
  );

  const handleAddPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPlaylistName.trim();
    if (!clean) return;
    await onCreatePlaylist(clean);
    setNewPlaylistName('');
    setCreatingPlaylist(false);
  };

  // Cards are drawn a screenful first, then the rest a chunk at a time between frames, so
  // a big library shows at once. Cards not drawn yet hold their place at a card's height.
  const cardActions = useRef<CardActions>(null!);
  cardActions.current = {
    longPressProps,
    cardLongPressFiredRef,
    selectRangeTo,
    startSelecting,
    toggleSelected,
    togglePicker: (id) => setPlaylistPickerScoreId((open) => (open === id ? null : id)),
    setActionSheetScoreId,
    onOpenScore,
    onWarmScore,
    onToggleFavorite,
    onEditScoreInfo,
    onShareScore,
    onExportScore,
    onRequestDeleteScores,
    onToggleScoreInPlaylist,
  };
  // A big library's cards, in blocks that each change only when something in them does.
  const renderBlocks = (list: ScoreRecord[]) => {
    const blocks: React.ReactNode[] = [];
    for (let i = 0; i < list.length; i += CARDS_PER_BLOCK) {
      const part = list.slice(i, i + CARDS_PER_BLOCK);
      const start = cardIndex;
      cardIndex += part.length;
      // The same for every block a range doesn't reach, so those stay as they are.
      const within = (from: number, to: number): NearRange => {
        const a = Math.max(0, from - start);
        const b = Math.min(part.length, to - start);
        return a < b ? [a, b] : [0, 0];
      };
      const [builtFrom, builtTo] = within(nearRange[0], nearRange[1]);
      const [eager0, eager1] = within(eagerFrom, eagerTo);
      const built = part.slice(builtFrom, builtTo);
      for (const s of built) builtNow.add(s.id);
      const any = built.length > 0;
      const picked = any && playlistPickerScoreId !== null && built.some((s) => s.id === playlistPickerScoreId);
      blocks.push(
        <CardBlock
          key={i}
          scores={part}
          builtFrom={builtFrom}
          builtTo={builtTo}
          eagerFrom={eager0}
          eagerTo={eager1}
          selectedIds={any && selectedIds.size > 0 && built.some((s) => selectedIds.has(s.id)) ? selectedIds : null}
          opened={any && built.some((s) => cardMarks.has(s.id)) ? cardMarks : null}
          markFavorites={markFavorites}
          selectMode={any && selectMode}
          hasPlaylists={any && playlists.length > 0}
          pickerId={picked ? playlistPickerScoreId : null}
          playlists={picked ? playlists : null}
          actions={cardActions}
        />,
      );
    }
    return blocks;
  };
  let cardIndex = 0;
  const builtNow = new Set<string>();
  useLayoutEffect(() => {
    builtIdsRef.current = builtNow;
  });
  const renderScoreCard = (score: ScoreRecord) => {
    const i = cardIndex++;
    const drawn =
      (i >= nearRange[0] && i < nearRange[1]) ||
      (keepAll && (i < mountedCards || builtIdsRef.current.has(score.id)));
    if (drawn) builtNow.add(score.id);
    else return <CardPlace key={score.id} id={score.id} />;
    return (
      <ScoreCard
        key={score.id}
        score={score}
        isSelected={selectedIds.has(score.id)}
        selectMode={selectMode}
        hasPlaylists={playlists.length > 0}
        pickerPlaylists={playlistPickerScoreId === score.id ? playlists : null}
        marks={cardMarksOf(score)}
        eager={i >= eagerFrom && i < eagerTo}
        actions={cardActions}
      />
    );
  };

  return (
    <div
      {...dropProps}
      onClick={() => {
        if (playlistPickerScoreId) setPlaylistPickerScoreId(null);
        if (bulkMenu) setBulkMenu(null);
      }}
      ref={rootRef}
      // How the library looks when Folio starts: only then is a picture kept for next time
      // (services/startPicture.ts).
      data-start-view={
        query === '' && collection === 'all' && selectedTags.length === 0 && !selectMode && !dragging && !phoneSearchOpen
          ? ''
          : undefined
      }
      // Set from the first frame: the cards' guessed height has to be right before
      // anything measures them, or the spot we come back to lands short.
      style={savedCardHeight ? ({ '--score-card-h': savedCardHeight } as React.CSSProperties) : undefined}
      className="folio-library relative flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* The drawing of a scenic theme (themes/themeScene.ts); not there with the others. */}
      <div aria-hidden className="folio-scene" />

      {/* Compact single-row header */}
      <header ref={headerRef} inert={covered} className="safe-pt relative z-30 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
        <div className="relative flex h-15 items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
        {/* The header doesn't scroll, so tapping the iPad's status bar no longer goes to the top. */}
        <button
          type="button"
          onClick={() => scrollRef.current?.scrollTo(0, 0)}
          aria-label="Folio: back to the top"
          title="Back to the top"
          className="flex min-h-11 min-w-8 shrink-0 touch-manipulation items-center gap-2"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm">
            <FileMusic className="h-4 w-4" aria-hidden />
          </span>
          <span className="hidden text-base font-semibold tracking-tight sm:inline">Folio</span>
        </button>

        <div className="flex flex-1 justify-end sm:hidden">
          <button
            type="button"
            onClick={() => setPhoneSearchOpen(true)}
            aria-label="Search library"
            className={`relative flex h-8 w-8 items-center justify-center rounded-full border bg-[var(--bg-surface)] ${
              query ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border-subtle)]'
            }`}
          >
            <Search className="h-4 w-4" />
          </button>
        </div>

        {phoneSearchOpen && (
          <div className="absolute inset-0 z-10 flex items-center gap-2 bg-[var(--bg-canvas)] px-3 sm:hidden">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="search"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                placeholder="Search title, composer, tag…"
                aria-label="Search library"
                className={`w-full rounded-full border border-[var(--accent)] bg-[var(--bg-surface)] py-1.5 pl-9 text-base outline-none [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none ${query ? 'pr-9' : 'pr-3'}`}
              />
              {query && (
                <button
                  type="button"
                  // Keeps the keyboard as it was: shut stays shut, open stays open.
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute top-1/2 right-1 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-90"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setPhoneSearchOpen(false);
              }}
              className="shrink-0 px-1 text-sm font-medium text-[var(--accent)]"
            >
              Cancel
            </button>
            {query && (
              <button
                type="button"
                onClick={() => setPhoneSearchOpen(false)}
                className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-1 text-sm font-semibold text-[var(--accent-fg)]"
              >
                Done
              </button>
            )}
          </div>
        )}

        <div className="relative hidden min-w-0 max-w-md flex-1 sm:block">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 sm:left-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title, composer, key, tag…  ( / )"
            aria-label="Search library"
            className={`w-full rounded-full border bg-[var(--bg-surface)] py-1.5 pl-9 text-sm outline-none sm:pl-10 transition-colors focus:border-[var(--accent)] [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none ${
              query ? 'border-[var(--accent)]/60 pr-9' : 'border-[var(--border-subtle)] pr-3 sm:pr-4'
            }`}
          />
          {query && (
            <button
              type="button"
              // Keeps the keyboard as it was: shut stays shut, open stays open.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => setQuery('')}
              aria-label="Clear search"
              title="Clear search"
              className="absolute top-1/2 right-1 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-90"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            onClick={onOpenImslp}
            title="Search IMSLP Public Domain Catalog"
            aria-label="IMSLP Catalog"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs sm:h-9 sm:px-3 font-medium hover:bg-[var(--bg-elevated)]"
          >
            <Library className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden md:inline">IMSLP</span>
          </button>

          <button
            type="button"
            onClick={onOpenCloud}
            title="Google Drive & Dropbox"
            aria-label="Cloud Sources"
            className="relative flex h-8 w-8 items-center justify-center rounded-full sm:h-9 sm:w-9 border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]"
          >
            <Cloud className="h-4 w-4" />
            <SyncPausedDot />
          </button>

          <button
            type="button"
            onClick={onOpenBackup}
            title="Transfer & Backup Entire Library"
            aria-label="Transfer and Backup Library"
            className="flex h-8 w-8 items-center justify-center rounded-full sm:h-9 sm:w-9 border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]"
          >
            <ArrowLeftRight className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onOpenSocial}
            title="Friends & Shared Scores"
            aria-label="Friends & Shared Scores"
            className="relative flex h-8 w-8 items-center justify-center rounded-full sm:h-9 sm:w-9 border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]"
          >
            <Users className="h-4 w-4" />
            {(inboxCount > 0 || onlineFriendsCount > 0 || serverOnline) && (
              <span
                className={`absolute top-1.5 right-1.5 h-2 w-2 rounded-full ${
                  inboxCount > 0
                    ? 'bg-amber-500'
                    : onlineFriendsCount > 0
                      ? 'bg-emerald-500'
                      : 'bg-emerald-500/60'
                }`}
              />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenThemes}
            title={`Theme: ${getThemeLabel(theme)}`}
            aria-label="Browse & choose color theme"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs sm:h-9 sm:px-3 font-medium hover:bg-[var(--bg-elevated)]"
          >
            <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden lg:inline">{getThemeLabel(theme)}</span>
          </button>

          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 sm:h-9 sm:px-3.5 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition-opacity hover:opacity-90"
          >
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Import</span>
          </button>
        </div>
        </div>
      </header>
      {/* Non-blocking status toast */}
      {toastMessage && !selectMode && (
        <div role="status" className="library-float fixed right-4 bottom-20 z-50 rounded-full bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold shadow-xl ring-1 ring-[var(--accent)]/40">
          {toastMessage}
        </div>
      )}

      {/* Everything under the header scrolls in here, not the page (services/libraryScroll.ts).
          It can take the focus, so the arrow keys, Space and Page Down scroll it. */}
      <div
        ref={scrollRef}
        tabIndex={-1}
        className="library-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none [scrollbar-gutter:stable]"
      >
      <main
        className={`mx-auto flex min-h-full w-full max-w-7xl flex-col gap-6 px-4 py-6 pb-24 sm:px-6 ${
          railRoom ? 'sm:pr-[72px]' : ''
        }`}
      >
        {!searching && (
          <div className="library-part empty:hidden">
            <InstallAppBanner />
          </div>
        )}

        {/* Recently Played Shelf with Friendly "Show" Size Control. Hidden while searching. */}
        {scores.length > 0 && !searching && (
          <section className="library-part flex flex-col gap-2.5">
            <div className="on-scene flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Recently Played</span>
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <span>Show</span>
                <select
                  aria-label="Recently played count"
                  value={settings.recentLimit}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      recentLimit: Number(e.target.value),
                    })
                  }
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] outline-none"
                >
                  {RECENT_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n === 0 ? 'Off' : `Last ${n}`}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {recentScores.length > 0 && (
              <div
                ref={recentRowRef}
                className="grid gap-3.5"
                style={{ gridTemplateColumns: `repeat(${recentColumns}, minmax(0, 150px))` }}
              >
                {recentScores.map((score) => (
                  <div
                    key={`recent-${score.id}`}
                    data-recent-id={score.id}
                    className={`group relative flex flex-col overflow-hidden rounded-2xl border ${markBorder(shelfMarks(markFavorites && score.favorite))} bg-[var(--bg-surface)] text-left shadow-xs transition-transform hover:-translate-y-0.5`}
                  >
                    <button
                      type="button"
                      {...longPressProps({
                        // Recent scores can't be selected, so holding one opens its options.
                        onLongPress: () => setActionSheetScoreId(score.id),
                        onOptions: () => setActionSheetScoreId(score.id),
                        onDown: () => onWarmScore(score),
                      })}
                      onPointerEnter={() => onWarmScore(score)}
                      onClick={() => {
                        if (cardLongPressFiredRef.current) {
                          cardLongPressFiredRef.current = false;
                          return;
                        }
                        lastOpenedFromLibrary = score.id;
                        onOpenScore(score.id);
                      }}
                      className="flex flex-1 touch-manipulation flex-col text-left select-none [-webkit-touch-callout:none]"
                    >
                      <div className="relative aspect-[3/4] w-full overflow-hidden">
                        <AnnotatedThumbnail
                          scoreId={score.id}
                          src={score.thumbnailDataUrl}
                          eager
                          alt=""
                          annotations={score.annotations}
                          annotationsVisible={score.annotationsVisible}
                        />
                        {score.favorite && (
                          <span className="absolute top-1.5 left-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--favorite)] text-[var(--favorite-fg)]">
                            <Star className="h-3 w-3 fill-current" />
                          </span>
                        )}
                        {score.pageCount > 0 && (
                          <span className="absolute right-1.5 bottom-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            {pagesLabel(score.pageCount)}
                          </span>
                        )}
                      </div>
                      <div className="py-2 pr-7 pl-2.5">
                        <p className="truncate text-xs font-semibold">{score.title}</p>
                        {score.composer && (
                          <p className="truncate text-[10px] text-[var(--text-muted)]">
                            {score.composer}
                          </p>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActionSheetScoreId(score.id);
                      }}
                      title={`Options for ${score.title}`}
                      aria-label={`More actions for ${score.title}`}
                      className="absolute right-1 bottom-1.5 flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Collections (All / Favorites / Playlists) + Select + Sort Bar. It sticks under the
            header so Select, filters and sort stay in reach wherever you've scrolled to. */}
          <div
            ref={stickyBarRef}
            inert={covered}
            className="library-bar sticky z-20 -mx-4 flex items-center justify-between gap-2 bg-[var(--bg-canvas)] px-4 py-2 sm:-mx-6 sm:px-6"
            style={
              barFixed
                ? {
                    top: headerHeight,
                    position: 'fixed',
                    left: barFixed.left,
                    width: barFixed.width,
                    marginLeft: 0,
                    marginRight: 0,
                  }
                : { top: 0 }
            }
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {/* As tall as the bar, so a finger has all of it to hit a chip (LABEL_BUTTON). */}
            <div className="-my-2 flex min-w-0 items-center gap-1.5 overflow-x-auto py-2 [scrollbar-width:none]">
              <button
                type="button"
                onClick={() => setCollection('all')}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  collection === 'all'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                }`}
              >
                All ({scores.length})
              </button>

              <button
                type="button"
                onClick={() => setCollection('favorites')}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  collection === 'favorites'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <Star className="h-3.5 w-3.5" />
                Favorites ({scores.filter((s) => s.favorite).length})
              </button>

              {playlists.map((pl) => {
                const active = collection === pl.id;
                const count = scores.filter((s) => s.playlistIds.includes(pl.id)).length;
                const label: LibraryLabel = { kind: 'playlist', id: pl.id, name: pl.name, count };
                return (
                  <button
                    key={pl.id}
                    type="button"
                    data-chosen-label={active || undefined}
                    {...chipProps(label, () => setCollection(pl.id))}
                    aria-pressed={active}
                    title={`Show ${pl.name}. Hold or right-click to rename or delete it.`}
                    className={`${LABEL_BUTTON} shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <ListMusic className="h-3 w-3" />
                    {pl.name} ({count})
                  </button>
                );
              })}

              {creatingPlaylist ? (
                <form
                  onSubmit={handleAddPlaylist}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--bg-surface)] px-2 py-0.5 ring-1 ring-[var(--accent)]"
                >
                  <input
                    type="text"
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    placeholder="Playlist name…"
                    autoFocus
                    className="w-28 bg-transparent px-1.5 py-1 text-xs outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-fg)]"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingPlaylist(false);
                      setNewPlaylistName('');
                    }}
                    className="p-0.5 text-[var(--text-muted)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingPlaylist(true)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-3.5 w-3.5" /> Playlist
                </button>
              )}
            </div>
              {/* After the chips and never scrolled away with them. */}
              <button
                type="button"
                onClick={() => setManaging('playlist')}
                title="Add, rename or delete playlists and tags"
                aria-label="Edit playlists and tags"
                className={`${LABEL_BUTTON} h-8 min-w-9 shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-medium hover:bg-[var(--bg-elevated)] sm:px-3 pointer-coarse:after:-inset-x-1`}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
                <span className="hidden sm:inline">Edit</span>
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {filtered.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (selectMode) exitSelectMode();
                    else startSelecting();
                  }}
                  title={selectMode ? 'Done selecting (Esc)' : 'Select scores (or press and hold one)'}
                  aria-label={selectMode ? 'Done selecting' : 'Select scores'}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold transition-colors sm:px-3 ${
                    selectMode
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  {/* Icon only on phones, so the collection chips keep their room */}
                  <span className={selectMode ? '' : 'hidden sm:inline'}>
                    {selectMode ? 'Done' : 'Select'}
                  </span>
                </button>
              )}

              <span className="relative inline-flex">
              {/* On phones the menu shrinks to an icon; tapping it still opens the native picker */}
              <ArrowUpDown className="pointer-events-none absolute top-1/2 left-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 sm:hidden" />
              <select
                aria-label="Sort scores"
                title="Sort scores"
                value={sortBy}
                onChange={(e) => handleSortChange(e.target.value as SortKey)}
                className="h-8 w-8 appearance-none rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium text-transparent outline-none sm:w-auto sm:appearance-auto sm:px-3 sm:text-[var(--text-primary)] [&>option]:text-[var(--text-primary)]"
              >
                <option value="lastOpened">Sort: Last Opened</option>
                <option value="dateAdded">Sort: Date Added</option>
                <option value="title">Sort: Title</option>
                <option value="composer">Sort: Composer</option>
                <option value="year">Sort: Year</option>
                <option value="pages">Sort: Length</option>
              </select>
              </span>

              {/* Which way round: says the current order, a click flips it */}
              <button
                type="button"
                onClick={toggleSortDirection}
                title={`${SORT_DIRECTIONS[sortBy][reversed ? 1 : 0]}. Click for ${SORT_DIRECTIONS[sortBy][
                  reversed ? 0 : 1
                ].toLowerCase()}.`}
                aria-label={`Sort order: ${SORT_DIRECTIONS[sortBy][reversed ? 1 : 0]}. Change to ${
                  SORT_DIRECTIONS[sortBy][reversed ? 0 : 1]
                }`}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-elevated)] sm:px-3"
              >
                {reversed ? (
                  <ArrowUpWideNarrow className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">{SORT_DIRECTIONS[sortBy][reversed ? 1 : 0]}</span>
              </button>
            </div>
          </div>
          {/* The bar's place (see barFixed). While the bar is in the page this takes no room: its
              -1.5rem cancels the gap-6 the column adds before it. While the bar is fixed (out of
              the column, so its own gap goes too) it is the bar's height, so nothing moves. */}
          <div
            ref={barSlotRef}
            aria-hidden
            className="library-bar-slot -mx-4 sm:-mx-6"
            style={barFixed ? { height: barFixed.height } : { marginTop: '-1.5rem' }}
          />

          {allTags.length > 0 ? (
            <div
              role="group"
              aria-label="Filter by tag"
              className="library-part on-scene -mt-4 flex flex-wrap items-center gap-1.5 pointer-coarse:gap-y-3 pointer-coarse:py-1.5"
            >
              <Tag className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden />
              {activeTags.map((tag) => (
                <button
                  key={tagKey(tag)}
                  type="button"
                  {...chipProps(tagLabel(tag), () => setSelectedTags((chosen) => renameChosen(chosen, tag, null)))}
                  title={`Stop filtering by ${tag}. Hold or right-click to rename or delete it.`}
                  aria-pressed
                  className={`${TAG_CHIP} bg-[var(--accent)] font-semibold text-[var(--accent-fg)]`}
                >
                  <span className="truncate">{tag}</span> <X className="h-3 w-3 shrink-0" />
                </button>
              ))}
              {activeTags.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSelectedTags([])}
                  title="Show scores with any tags again"
                  className={`${TAG_CHIP} font-semibold text-[var(--text-primary)] underline underline-offset-2`}
                >
                  Clear
                </button>
              )}
              {shownTags.map(({ tag, count }) => (
                <button
                  key={tagKey(tag)}
                  type="button"
                  {...chipProps(tagLabel(tag), () => setSelectedTags((chosen) => [...renameChosen(chosen, tag, null), tag]))}
                  title={
                    activeTags.length > 0
                      ? `Show only those also tagged ${tag}: ${count}. Hold or right-click to rename or delete it.`
                      : `Show the ${count} ${count === 1 ? 'score' : 'scores'} tagged ${tag}. Hold or right-click to rename or delete it.`
                  }
                  className={`${TAG_CHIP} bg-[var(--bg-surface)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)]`}
                >
                  <span className="truncate">{tag}</span>
                  <span className="text-[var(--text-muted)] tabular-nums">{count}</span>
                </button>
              ))}
              {activeTags.length === 0 && moreTags.length === 0 && (
                <span className="py-0.5 text-[11px] text-[var(--text-muted)]">No tags on these scores</span>
              )}
              {moreTags.length > fewTags + 2 && (
                <button
                  type="button"
                  onClick={() => showEveryTag(!everyTag)}
                  aria-expanded={everyTag}
                  className={`${TAG_CHIP} font-semibold text-[var(--text-primary)] underline underline-offset-2`}
                >
                  {everyTag ? 'Show Fewer' : `Show All ${moreTags.length}`}
                </button>
              )}
              {editTags}
            </div>
          ) : (
            // No tags yet: say where tags come from instead of hiding the row (iPad and up;
            // phones keep the room for scores, and have the playlists' Edit button).
            filtered.length > 0 && (
              <div className="library-part on-scene -mt-4 hidden items-center gap-1.5 text-[11px] text-[var(--text-muted)] sm:flex">
                <Tag className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>{availableTags.length > 0 ? 'No score has a tag yet.' : 'No tags yet.'}</span>
                <button
                  type="button"
                  onClick={() => startSelecting()}
                  className="font-medium underline decoration-dotted underline-offset-2 hover:text-[var(--text-primary)]"
                >
                  Select scores to tag them
                </button>
                {editTags}
              </div>
            )
          )}

        {/* Thumbnail-First Sheet Music Grid */}
        {filtered.length === 0 ? (
          <div className="library-part on-scene flex flex-1 flex-col items-center justify-center gap-3 py-20 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
              <FileMusic className="h-7 w-7" />
            </div>
            <p className="text-sm font-medium">
              {scores.length === 0 ? 'Your library is empty' : 'No matching scores'}
            </p>
            <div className="mt-1 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={onOpenImport}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--accent-fg)]"
              >
                <Upload className="h-3.5 w-3.5" />
                Import PDFs or Images
              </button>
              <button
                type="button"
                onClick={onOpenImslp}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold ring-1 ring-[var(--border-subtle)]"
              >
                <Library className="h-3.5 w-3.5 text-[var(--accent)]" />
                Browse IMSLP
              </button>
              <button
                type="button"
                onClick={onOpenBackup}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold ring-1 ring-[var(--border-subtle)]"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-[var(--accent)]" />
                Restore Backup
              </button>
            </div>
          </div>
        ) : sortGroups ? (
          <div ref={gridRef} className="library-part flex flex-col gap-7">
            {sortGroups.map((group) => (
              <section key={group.key} className="flex flex-col gap-3">
                <div className="on-scene flex items-center gap-3">
                  <h2 className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                    {group.label}
                  </h2>
                  <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-muted)]">
                    {group.scores.length}
                  </span>
                  <div className="h-px flex-1 bg-[var(--border-subtle)]" />
                </div>
                {keepAll ? (
                  <div className={CARD_GRID}>{group.scores.map(renderScoreCard)}</div>
                ) : (
                  <div className="flex flex-col gap-5">{renderBlocks(group.scores)}</div>
                )}
              </section>
            ))}
          </div>
        ) : keepAll ? (
          <div key="one" ref={gridRef} className={`library-part ${CARD_GRID}`}>
            {filtered.map(renderScoreCard)}
          </div>
        ) : (
          <div key="blocks" ref={gridRef} className="library-part flex flex-col gap-5">
            {renderBlocks(filtered)}
          </div>
        )}

        <footer className="library-part on-scene mt-12 flex items-center justify-center gap-3 pb-4 text-[11px] text-[var(--text-muted)] opacity-70">
          <a href="./privacy.html" className="hover:text-[var(--text-primary)] hover:underline">
            Privacy Policy
          </a>
          <span aria-hidden="true">·</span>
          <a href="./terms.html" className="hover:text-[var(--text-primary)] hover:underline">
            Terms of Service
          </a>
        </footer>
      </main>
      </div>

      {filtered.length > 0 && (
        <LibraryOverview
          thumbsReady={railReady}
          gridKey={sortGroups ? 'grouped' : keepAll ? 'flat' : 'blocks'}
          items={overviewItems}
          recents={overviewRecents}
          recentsRef={recentRowRef}
          scrollRef={scrollRef}
          gridRef={gridRef}
          topInset={topInset}
          bottomInset={selectMode ? selBarH + 24 : 0}
          onVisibleChange={setOverviewVisible}
        />
      )}

      {/* Floating Multi-Select Bulk Action Bar */}
      {selectMode && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex flex-col items-center gap-2 px-3"
        >
          {toastMessage ? (
            // What the last action did, just above the bar where your finger is, instead
            // of in a corner where it is easy to miss.
            <p
              role="status"
              className="pointer-events-none flex max-w-full items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-4 py-2 text-center text-sm font-semibold shadow-xl ring-1 ring-[var(--accent)]/50"
            >
              <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              {toastMessage}
            </p>
          ) : selectedScores.length <= 1 && filtered.length > 2 && !bulkMenu && (
            // Feedforward: tells you how to pick a range before you need it, in the
            // words that match your device (Shift-click needs a keyboard).
            <p
              role="note"
              className="pointer-events-none max-w-full rounded-full bg-black/75 px-3 py-1 text-center text-[11px] font-medium text-white shadow-md"
            >
              {lastPointerRef.current === 'mouse'
                ? 'Tip: Shift-click (or hold) another score to select everything between'
                : 'Tip: hold another score to select everything between'}
            </p>
          )}
          <div
            ref={selBarRef}
            onClick={() => setBulkMenu(null)}
            className="relative flex max-w-full flex-wrap items-center justify-center gap-x-1 gap-y-1 rounded-[28px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.34)] ring-1 ring-[var(--accent)]/35 sm:rounded-full sm:pr-2.5">
            {bulkMenu && selectedScores.length > 0 && (
              <BulkMenu
                kind={bulkMenu}
                targets={selectedScores}
                input={bulkMenuInput}
                onInput={setBulkMenuInput}
                availableTags={availableTags}
                playlists={playlists}
                onTag={(tag, add) => onBulkTag(selectedScores, tag, add)}
                onPlaylist={(id, add) => onBulkAddToPlaylist(selectedScores, id, add)}
                onCreatePlaylist={async (name) => {
                  const id = await onCreatePlaylist(name);
                  onBulkAddToPlaylist(selectedScores, id, true);
                }}
              />
            )}
            {/* Two groups that wrap as wholes: on a narrow screen (an iPad held upright) the
                count and the actions each get a row, rather than one button left alone. */}
            <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={exitSelectMode}
              title="Done selecting (Esc)"
              aria-label="Done selecting"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-elevated)] hover:opacity-85 pointer-coarse:h-11 pointer-coarse:w-11"
            >
              <X className="h-4 w-4" />
            </button>
            <span className="px-1 text-sm font-semibold" aria-live="polite">
              {selectedScores.length} selected
            </span>
            <button
              type="button"
              onClick={() => {
                if (selectedIds.size === filtered.length) {
                  setSelectedIds(new Set());
                } else {
                  setSelectedIds(new Set(filtered.map((s) => s.id)));
                }
              }}
              className="h-10 rounded-full bg-[var(--bg-elevated)] px-3.5 text-[13px] font-medium hover:opacity-85 pointer-coarse:h-11 pointer-coarse:text-sm"
            >
              {selectedIds.size === filtered.length ? 'Clear' : 'Select All'}
            </button>

            </div>

            <div className="flex flex-wrap items-center justify-center gap-1">

            <button
              type="button"
              disabled={selectedScores.length === 0}
              onClick={() => onBulkFavorite(selectedScores)}
              aria-pressed={allSelectedFavorite}
              title={allSelectedFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
              className={`${BAR_BUTTON} ${allSelectedFavorite ? 'bg-amber-500/15 hover:bg-amber-500/25' : ''}`}
            >
              <Star
                key={allSelectedFavorite ? 'on' : 'off'}
                className={`h-4 w-4 text-amber-500 ${allSelectedFavorite ? 'fill-current motion-safe:animate-[fav-pop_280ms_ease-out]' : ''}`}
              />
              {allSelectedFavorite ? 'Favorited' : 'Favorite'}
            </button>

            <button
              type="button"
              disabled={selectedScores.length === 0}
              aria-expanded={bulkMenu === 'tag'}
              aria-haspopup="dialog"
              onClick={(e) => {
                e.stopPropagation();
                setBulkMenuInput('');
                setBulkMenu((m) => (m === 'tag' ? null : 'tag'));
              }}
              className={`${BAR_BUTTON} ${
                bulkMenu === 'tag' ? 'bg-[var(--bg-elevated)]' : ''
              }`}
            >
              <Tag className="h-4 w-4" /> Tag
            </button>

            <button
              type="button"
              disabled={selectedScores.length === 0}
              aria-expanded={bulkMenu === 'playlist'}
              aria-haspopup="dialog"
              onClick={(e) => {
                e.stopPropagation();
                setBulkMenuInput('');
                setBulkMenu((m) => (m === 'playlist' ? null : 'playlist'));
              }}
              className={`${BAR_BUTTON} ${
                bulkMenu === 'playlist' ? 'bg-[var(--bg-elevated)]' : ''
              }`}
            >
              <ListMusic className="h-4 w-4" /> Playlist
            </button>

            <button
              type="button"
              disabled={selectedScores.length === 0}
              onClick={() => onBulkDownload(selectedScores)}
              className={BAR_BUTTON}
            >
              <Download className="h-4 w-4" /> Download
            </button>

            <button
              type="button"
              disabled={selectedScores.length === 0}
              onClick={() => onBulkShareBundles(selectedScores)}
              className={BAR_BUTTON}
            >
              <Share2 className="h-4 w-4" /> Share
            </button>

            <button
              type="button"
              disabled={selectedScores.length === 0}
              onClick={() => {
                onRequestDeleteScores(selectedScores);
                exitSelectMode();
              }}
              className={`${BAR_BUTTON} bg-red-600/15 font-semibold text-red-500 hover:bg-red-600 hover:text-white`}
            >
              <Trash2 className="h-4 w-4" /> Delete
            </button>
            </div>
          </div>
        </div>
      )}

      {/* Touch-friendly Score Action Sheet (iPad / Mobile / Desktop "..." menu) */}
      <dialog
        ref={actionDialogRef}
        {...({ closedby: 'any' } as Record<string, string>)}
        aria-labelledby="score-actions-title"
        onClose={() => setActionSheetScoreId(null)}
        className="folio-dialog !max-w-[min(92vw,380px)]"
      >
        {actionSheetScore && (
          <div className="flex flex-col p-4">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
              <div className="min-w-0">
                <h2 id="score-actions-title" className="truncate text-sm font-semibold">
                  {actionSheetScore.title}
                </h2>
                <p className="truncate text-xs text-[var(--text-muted)]">
                  {[actionSheetScore.composer, pagesLabel(actionSheetScore.pageCount)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActionSheetScoreId(null)}
                aria-label="Close options"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-2 flex flex-col gap-1">
              <button
                type="button"
                onClick={() => {
                  const target = actionSheetScore;
                  setActionSheetScoreId(null);
                  if (filtered.some((s) => s.id === target.id)) startSelecting(target.id);
                  else startSelecting();
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
              >
                <CheckSquare className="h-4 w-4 text-[var(--text-muted)]" />
                <span>Select</span>
                <span className="ml-auto text-[11px] text-[var(--text-muted)]">or press and hold a score</span>
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite(actionSheetScore)}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
              >
                <Star
                  className={`h-4 w-4 ${
                    actionSheetScore.favorite
                      ? 'fill-amber-400 text-amber-400'
                      : 'text-[var(--text-muted)]'
                  }`}
                />
                <span>
                  {actionSheetScore.favorite ? 'Remove from Favorites' : 'Add to Favorites'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetScore;
                  setActionSheetScoreId(null);
                  onEditScoreInfo(target);
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
              >
                <SlidersHorizontal className="h-4 w-4 text-[var(--text-muted)]" />
                <span>Details & Tags</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetScore;
                  setActionSheetScoreId(null);
                  onShareScore(target);
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
              >
                <Share2 className="h-4 w-4 text-[var(--text-muted)]" />
                <span>Share / AirDrop</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetScore;
                  setActionSheetScoreId(null);
                  onExportScore(target);
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-medium transition-colors hover:bg-[var(--bg-elevated)] active:scale-[0.99]"
              >
                <Download className="h-4 w-4 text-[var(--text-muted)]" />
                <span>Download PDF</span>
              </button>

              <QuickChips
                key={`tags-${actionSheetScore.id}`}
                icon={<Tag className="h-3.5 w-3.5" />}
                title="Tags"
                items={[
                  // This score's tags first, then the rest of the library's.
                  ...actionSheetScore.tags.map((t) => ({ id: t, label: t, on: true })),
                  ...availableTags
                    .filter((t) => !actionSheetScore.tags.some((h) => h.trim().toLowerCase() === t.toLowerCase()))
                    .map((t) => ({ id: t, label: t, on: false })),
                ]}
                onToggle={(tag, on) => onBulkTag([actionSheetScore], tag, on)}
                newLabel="New tag"
                placeholder="Tag name"
                maxLength={40}
                onCreate={(name) => onBulkTag([actionSheetScore], name, true)}
              />

              <QuickChips
                key={`playlists-${actionSheetScore.id}`}
                icon={<ListMusic className="h-3.5 w-3.5" />}
                title="Playlists"
                items={playlists.map((pl) => ({
                  id: pl.id,
                  label: pl.name,
                  on: actionSheetScore.playlistIds.includes(pl.id),
                }))}
                onToggle={(id) => onToggleScoreInPlaylist(actionSheetScore, id)}
                newLabel="New playlist"
                placeholder="Playlist name"
                maxLength={60}
                onCreate={async (name) => {
                  const target = actionSheetScore;
                  const id = await onCreatePlaylist(name);
                  onBulkAddToPlaylist([target], id, true);
                }}
              />

              <div className="my-1 h-px bg-[var(--border-subtle)]" />

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetScore;
                  setActionSheetScoreId(null);
                  onRequestDeleteScores([target]);
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-left text-sm font-semibold text-red-500 transition-colors hover:bg-red-500/10 active:scale-[0.99]"
              >
                <Trash2 className="h-4 w-4" />
                <span>Delete Score</span>
              </button>
            </div>
          </div>
        )}
      </dialog>

      {/* Before LabelModal, which opens over it: Back closes the last one in the page. */}
      <LabelsModal
        kind={managing}
        tags={managedTags}
        playlists={managedPlaylists}
        onKind={setManaging}
        onCreate={async (kind, name) => {
          if (kind === 'tag') onCreateTag(name);
          else await onCreatePlaylist(name);
        }}
        onRename={setEditingLabel}
        onDelete={setLabelToDelete}
        onClose={() => setManaging(null)}
      />
      <LabelModal
        label={editingLabel ?? labelToDelete}
        toDelete={!editingLabel && labelToDelete !== null}
        all={
          editingLabel?.kind === 'playlist'
            ? playlists
            : availableTags.map((tag) => ({ id: tag.toLowerCase(), name: tag }))
        }
        onRename={renameLabel}
        onDelete={deleteLabel}
        onClose={() => {
          setEditingLabel(null);
          setLabelToDelete(null);
        }}
      />

      {/* Drag & drop overlay */}
      {dragging && (
        <div className="pointer-events-none fixed inset-4 z-50 flex flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-canvas)]/95">
          <Upload className="h-8 w-8 text-[var(--accent)]" />
          <p className="text-sm font-semibold">
            Drop PDFs, Sheet Music Images, .folio, or .foliolib Backups
          </p>
        </div>
      )}
    </div>
  );
};
