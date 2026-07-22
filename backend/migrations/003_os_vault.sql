-- HQ/OS Phase 4 — the Obsidian bridge (read path storage).
-- os_vault_notes/links/chunks mirror the vault; FTS5 is the keyword leg of
-- hybrid search. The vector leg (vec0 virtual table) is created at runtime
-- after the sqlite-vec extension loads — never in a migration.

CREATE TABLE IF NOT EXISTS os_vault_notes (
  path             TEXT PRIMARY KEY,   -- vault-relative, forward slashes
  title            TEXT NOT NULL,
  frontmatter_json TEXT,
  tags_json        TEXT,
  mtime            INTEGER NOT NULL,   -- ms epoch
  size             INTEGER NOT NULL,
  hash             TEXT NOT NULL,      -- sha1 of content
  indexed_at       TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS os_vault_links (
  src      TEXT NOT NULL,              -- note path
  dst      TEXT NOT NULL,              -- resolved note path, or raw [[target]] if unresolved
  resolved INTEGER DEFAULT 1,
  PRIMARY KEY (src, dst)
);
CREATE INDEX IF NOT EXISTS idx_vault_links_dst ON os_vault_links(dst);

CREATE TABLE IF NOT EXISTS os_vault_chunks (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  path    TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  heading TEXT,
  text    TEXT NOT NULL,
  hash    TEXT NOT NULL,               -- sha1 of chunk text; embeddings re-made on change only
  embedded INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vault_chunks_path ON os_vault_chunks(path);

CREATE VIRTUAL TABLE IF NOT EXISTS os_vault_fts USING fts5(
  path UNINDEXED,
  title,
  body
);

-- Provenance ledger for the write path: HQ may only overwrite/append files it
-- created (all under the vault's HQ/ folder). This is the source of truth.
CREATE TABLE IF NOT EXISTS os_vault_writes (
  path       TEXT NOT NULL,
  action     TEXT NOT NULL,            -- create | append
  hash       TEXT NOT NULL,            -- sha1 of the file content after the write
  ts         TEXT DEFAULT (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_vault_writes_path ON os_vault_writes(path);
