import React, { useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { FriendView } from '../services/socialClient';

/** A search box shows once there are more friends than this. */
export const FRIEND_SEARCH_FROM = 7;
/** Rows drawn at first; more on request, so a very long list never slows a window down. */
const FIRST_ROWS = 60;
const MORE_ROWS = 200;

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const isPlaying = (f: FriendView) =>
  Boolean(f.currentlyPlaying) || (f.sessions ?? []).some(Boolean);

/** Playing first, then online, then by name. */
function rank(friends: FriendView[]): FriendView[] {
  const score = (f: FriendView) => (isPlaying(f) ? 0 : f.online ? 1 : 2);
  return [...friends].sort(
    (a, b) =>
      score(a) - score(b) ||
      (a.displayName.trim() || a.friendCode).localeCompare(b.displayName.trim() || b.friendCode, undefined, {
        sensitivity: 'base',
      }),
  );
}

export interface FriendListView {
  query: string;
  setQuery: (q: string) => void;
  /** Whether the list is long enough to need a search box. */
  searchable: boolean;
  /** The rows to draw, in order. */
  shown: FriendView[];
  /** How many match the search (shown may hold fewer). */
  matches: number;
  onlineCount: number;
  showMore: () => void;
}

/**
 * The order and search of a friends list. The order is set when the window opens (playing,
 * online, then by name) and then kept, so a row never jumps away from a finger about to tap it
 * as friends come and go; friends added meanwhile go at the top.
 */
const NO_NOTES: Record<string, string> = {};

export function useFriendList(
  friends: FriendView[],
  open: boolean,
  notes: Record<string, string> = NO_NOTES,
): FriendListView {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(FIRST_ROWS);
  const orderRef = useRef<Map<string, number> | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      orderRef.current = null;
      setQuery('');
      setLimit(FIRST_ROWS);
    }
  }

  const ordered = useMemo(() => {
    let order = orderRef.current;
    if (!order) {
      order = new Map(rank(friends).map((f, i) => [f.userId, i]));
      orderRef.current = order;
    } else {
      // Someone added while the window is open goes to the top, where it can be seen at once.
      const added = friends.filter((f) => !order!.has(f.userId));
      if (added.length) {
        let top = 0;
        for (const v of order.values()) if (v < top) top = v;
        for (const f of rank(added).reverse()) order.set(f.userId, --top);
      }
    }
    const map = order;
    return [...friends].sort((a, b) => (map.get(a.userId) ?? 0) - (map.get(b.userId) ?? 0));
    // `open` resets the order (above) when the window opens again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friends, open]);

  const searchText = useMemo(
    () =>
      new Map(
        friends.map((f) => [
          f.userId,
          fold(`${f.displayName} ${f.instrument} ${f.friendCode} ${notes[f.userId] ?? ''}`),
        ]),
      ),
    [friends, notes],
  );

  const searchable = friends.length >= FRIEND_SEARCH_FROM;
  const needle = searchable ? fold(query.trim()) : '';
  const matching = useMemo(
    () => (needle ? ordered.filter((f) => searchText.get(f.userId)?.includes(needle)) : ordered),
    [ordered, needle, searchText],
  );

  return {
    query,
    setQuery: (q) => {
      setQuery(q);
      setLimit(FIRST_ROWS);
    },
    searchable,
    shown: matching.length > limit ? matching.slice(0, limit) : matching,
    matches: matching.length,
    onlineCount: friends.reduce((n, f) => n + (f.online ? 1 : 0), 0),
    showMore: () => setLimit((l) => l + MORE_ROWS),
  };
}

/** Each row is only laid out and painted while it's near the visible part of the list. */
export const friendRowStyle: React.CSSProperties = {
  contentVisibility: 'auto',
  containIntrinsicSize: 'auto 52px',
};

export const FriendSearchBox: React.FC<{ list: FriendListView; label?: string }> = ({
  list,
  label = 'Search friends',
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  return list.searchable ? (
    <div className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
        aria-hidden
      />
      <input
        ref={inputRef}
        type="search"
        value={list.query}
        onChange={(e) => list.setQuery(e.target.value)}
        placeholder={`${label} by name, instrument or code`}
        aria-label={label}
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pr-9 pl-8 text-xs outline-none focus:border-[var(--accent)] [&::-webkit-search-cancel-button]:hidden"
      />
      {list.query && (
        <button
          type="button"
          onClick={() => {
            list.setQuery('');
            inputRef.current?.focus();
          }}
          aria-label="Clear search"
          className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  ) : null;
};

/** "No friends match" or "Show N more", under a list. */
export const FriendListFooter: React.FC<{ list: FriendListView }> = ({ list }) => {
  if (list.matches === 0 && list.query) {
    return (
      <p className="rounded-xl bg-[var(--bg-canvas)] px-3 py-3 text-center text-[11px] text-[var(--text-muted)]">
        No friends match &ldquo;{list.query.trim()}&rdquo;
      </p>
    );
  }
  const hidden = list.matches - list.shown.length;
  if (hidden <= 0) return null;
  return (
    <button
      type="button"
      onClick={list.showMore}
      className="rounded-xl bg-[var(--bg-canvas)] px-3 py-2.5 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--bg-elevated)]"
    >
      {hidden <= MORE_ROWS ? `Show ${hidden} more` : `Show ${MORE_ROWS} more (${hidden} not shown)`}
    </button>
  );
};
