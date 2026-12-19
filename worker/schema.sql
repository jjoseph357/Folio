-- Folio Friends, Live Presence, and Shared Scores (Cloudflare D1 SQLite)

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  instrument TEXT NOT NULL DEFAULT '',
  friend_code TEXT NOT NULL UNIQUE,
  last_seen_at INTEGER NOT NULL DEFAULT 0,
  playing_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_profiles_friend_code ON profiles(friend_code);

CREATE TABLE IF NOT EXISTS friendships (
  user_id TEXT NOT NULL,
  friend_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL,
  from_display_name TEXT NOT NULL,
  to_user_id TEXT,
  meta_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shares_to_user ON shares(to_user_id, created_at DESC);

-- One row per open copy of Folio (a browser tab or the home-screen app), so friends can see
-- when someone has several open. The worker also creates this table itself if it's missing.
CREATE TABLE IF NOT EXISTS presence_tabs (
  user_id TEXT NOT NULL,
  tab_id TEXT NOT NULL,
  playing_json TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, tab_id)
);

-- PDFs stored in 512 KB chunks so multi-MB scores fit cleanly inside D1's per-row size limit
CREATE TABLE IF NOT EXISTS share_pdf_chunks (
  share_id TEXT NOT NULL,
  chunk_idx INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (share_id, chunk_idx)
);

-- Limits on wrong friend codes, new friends and sending (see src/safety.ts). The worker also
-- creates these itself if they're missing.
CREATE TABLE IF NOT EXISTS rate_events (
  key TEXT NOT NULL,
  at INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events(key, at);

-- Someone you removed can't add you back with your friend code.
CREATE TABLE IF NOT EXISTS friend_blocks (
  user_id TEXT NOT NULL,
  blocked_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);

-- IMSLP download counts, kept a week so works rank at once for the next person.
CREATE TABLE IF NOT EXISTS imslp_stats (
  title TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  at INTEGER NOT NULL
);
