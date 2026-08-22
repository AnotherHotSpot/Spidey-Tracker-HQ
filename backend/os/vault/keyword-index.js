// The keyword leg of vault search, created at RUNTIME rather than in a
// migration — for exactly the reason the vector leg is (see store.js):
// whether the table can exist at all depends on the machine.
//
// FTS5 is missing from several shipping Node versions (backend/lib/sqlite-caps.js
// has the version matrix). A migration that assumes it is a hard install
// failure on those runtimes — and worse, a BUILD failure, because `next build`
// evaluates every route module and so runs the migrations. Creating the table
// here means one optional feature degrades instead of the whole app dying.
//
// Two shapes, same three columns (path, title, body) so every write site in
// store.js is identical either way:
//
//   fts5  a real FTS5 virtual table — ranked BM25 search with snippets.
//   like  a plain table with the same columns — substring search, no ranking
//         beyond "how many of your words matched". Noticeably dumber, and only
//         reachable on a Node without FTS5. Vector search (sqlite-vec) is
//         unaffected and still carries most of the quality on those machines.
//
// An existing database decides for itself: if os_vault_fts is already there,
// its own DDL says which mode this vault is in. Upgrading Node later does not
// silently switch modes mid-vault — swapping the table throws its rows away, so
// it happens only on an explicit reindex, which refills them (see rescan() in
// index.js).
import { db } from '../db.js';
import { singleton } from '../../runtime.js';
import { fts5Available } from '../../lib/sqlite-caps.js';

const state = singleton('os.vault.fts', () => ({ mode: null }));

/**
 * Create the keyword table if absent and return the mode in force:
 * 'fts5' | 'like'. Idempotent and cheap after the first call.
 */
export function ensureKeywordIndex() {
  if (state.mode) return state.mode;

  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type IN ('table','view') AND name = 'os_vault_fts'")
    .get();
  if (existing) {
    // Trust what is on disk. A vault indexed under FTS5 keeps using it even if
    // this probe were to fail, and one indexed as a plain table stays plain
    // until a reindex — mixing MATCH against a non-FTS table is an error, not
    // a degradation.
    state.mode = /\busing\s+fts5\b/i.test(existing.sql || '') ? 'fts5' : 'like';
    return state.mode;
  }

  if (fts5Available(db)) {
    db.exec(`CREATE VIRTUAL TABLE os_vault_fts USING fts5(
      path UNINDEXED,
      title,
      body
    )`);
    state.mode = 'fts5';
  } else {
    db.exec(`CREATE TABLE os_vault_fts (
      path  TEXT NOT NULL,
      title TEXT,
      body  TEXT
    )`);
    // FTS5 indexes `path UNINDEXED` for free; the plain table needs the index
    // to keep the per-note DELETE in indexNote() from scanning the vault.
    db.exec('CREATE INDEX IF NOT EXISTS idx_vault_fts_path ON os_vault_fts(path)');
    state.mode = 'like';
  }
  return state.mode;
}

/** 'fts5' | 'like' — what keyword search will actually do. */
export const keywordMode = () => ensureKeywordIndex();

/** True when ranked full-text search is available (vs. the substring fallback). */
export const rankedKeywordSearch = () => ensureKeywordIndex() === 'fts5';

/**
 * Drop the keyword table so the next ensure rebuilds it in the mode this Node
 * supports. Only useful after a Node upgrade adds FTS5 to an existing vault —
 * the caller must reindex afterwards, because this throws the rows away.
 */
export function resetKeywordIndex() {
  db.exec('DROP TABLE IF EXISTS os_vault_fts');
  state.mode = null;
  return ensureKeywordIndex();
}
