// The vault index store: os_vault_notes / links / chunks / FTS5, plus the
// sqlite-vec vector table (created here at runtime, after the extension
// loads — if loading fails on this machine, search degrades to FTS-only and
// says so, it never crashes).
import { readFileSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { db } from '../db.js';
import { singleton } from '../../runtime.js';
import { parseNote, chunkNote, sha1 } from './parse.js';
import { embed, embedderReady, embedderError } from './embedder.js';
import { ensureKeywordIndex, keywordMode } from './keyword-index.js';
import { emit } from '../events.js';

const require = createRequire(import.meta.url);

// Shared across BOTH module graphs (server ESM + Next bundle) — see
// backend/runtime.js. This state used to be plain module-level `let`s, which
// forked per graph: initVectorTable() ran only in the server graph, so any
// route-handler code path saw vecReady === false. Net effect in production:
// /api/os/vault/search silently degraded to FTS-only, and chunks indexed via
// /api/os/vault/reindex were written with embedded = 0 and never queued —
// permanently, because the next boot saw every file 'unchanged' and never
// re-scheduled the queue either.
const state = singleton('os.vault.vec', () => ({ ready: false, queueRunning: false }));

export function initVectorTable() {
  if (state.ready) return true; // the shared connection already has vec0 loaded
  try {
    const sqliteVec = require('sqlite-vec');
    db.enableLoadExtension(true);
    sqliteVec.load(db);
    db.enableLoadExtension(false);
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS os_vault_vec USING vec0(embedding float[384])');
    state.ready = true;
    // Recovery: pick up chunks a previous run left unembedded (crash, model
    // not yet downloaded, pre-fix strandings). Without this kick they'd wait
    // for their note to change again.
    scheduleEmbedQueue();
  } catch (e) {
    console.warn('[os/vault] sqlite-vec unavailable — hybrid search runs FTS-only:', e.message);
    state.ready = false;
  }
  return state.ready;
}

export const vectorsEnabled = () => state.ready;

// ---- filesystem helpers -------------------------------------------------------

export function walkVault(vaultPath) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue; // .obsidian, .git, .trash
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(abs);
    }
  };
  walk(vaultPath);
  return files;
}

export const relPath = (vaultPath, abs) =>
  path.relative(vaultPath, abs).split(path.sep).join('/');

// ---- indexing -----------------------------------------------------------------

/** Index one file. Returns 'unchanged' | 'indexed' | 'removed'. */
export function indexFile(vaultPath, abs) {
  ensureKeywordIndex(); // FTS5 table or its plain-table stand-in — see keyword-index.js
  const rel = relPath(vaultPath, abs);
  let raw, st;
  try {
    st = statSync(abs);
    raw = readFileSync(abs, 'utf8');
  } catch {
    return removeNote(rel); // gone between event and read
  }
  const hash = sha1(raw);
  const existing = db.prepare('SELECT hash FROM os_vault_notes WHERE path = ?').get(rel);
  if (existing && existing.hash === hash) return 'unchanged';

  const note = parseNote(raw, rel);
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO os_vault_notes (path, title, frontmatter_json, tags_json, mtime, size, hash)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(path) DO UPDATE SET title=excluded.title,
         frontmatter_json=excluded.frontmatter_json, tags_json=excluded.tags_json,
         mtime=excluded.mtime, size=excluded.size, hash=excluded.hash,
         indexed_at=strftime('%Y-%m-%d %H:%M:%S','now','localtime')`
    ).run(rel, note.title, JSON.stringify(note.frontmatter), JSON.stringify(note.tags),
          Math.round(st.mtimeMs), st.size, hash);

    db.prepare('DELETE FROM os_vault_links WHERE src = ?').run(rel);
    const insLink = db.prepare(
      'INSERT OR IGNORE INTO os_vault_links (src, dst, resolved) VALUES (?,?,?)'
    );
    for (const target of note.links) {
      const resolved = resolveTarget(target);
      insLink.run(rel, resolved ?? target, resolved ? 1 : 0);
    }

    db.prepare('DELETE FROM os_vault_fts WHERE path = ?').run(rel);
    db.prepare('INSERT INTO os_vault_fts (path, title, body) VALUES (?,?,?)')
      .run(rel, note.title, note.body);

    // Chunks: keep rows whose hash survived (their embeddings stay valid).
    const oldChunks = db.prepare('SELECT id, hash FROM os_vault_chunks WHERE path = ?').all(rel);
    const newChunks = chunkNote(note.body, note.title);
    const newHashes = new Set(newChunks.map((c) => c.hash));
    const keep = new Set();
    for (const oc of oldChunks) {
      if (newHashes.has(oc.hash) && !keep.has(oc.hash)) keep.add(oc.hash);
      else dropChunk(oc.id);
    }
    const insChunk = db.prepare(
      'INSERT INTO os_vault_chunks (path, seq, heading, text, hash) VALUES (?,?,?,?,?)'
    );
    for (const c of newChunks) {
      if (keep.has(c.hash)) continue;
      insChunk.run(rel, c.seq, c.heading, c.text, c.hash);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  scheduleEmbedQueue();
  return 'indexed';
}

function dropChunk(id) {
  db.prepare('DELETE FROM os_vault_chunks WHERE id = ?').run(id);
  if (state.ready) {
    try { db.prepare('DELETE FROM os_vault_vec WHERE rowid = ?').run(BigInt(id)); } catch { /* absent */ }
  }
}

export function removeNote(rel) {
  ensureKeywordIndex();
  const chunks = db.prepare('SELECT id FROM os_vault_chunks WHERE path = ?').all(rel);
  for (const c of chunks) dropChunk(c.id);
  db.prepare('DELETE FROM os_vault_chunks WHERE path = ?').run(rel);
  db.prepare('DELETE FROM os_vault_fts WHERE path = ?').run(rel);
  db.prepare('DELETE FROM os_vault_links WHERE src = ?').run(rel);
  db.prepare('DELETE FROM os_vault_notes WHERE path = ?').run(rel);
  return 'removed';
}

// Wikilink target -> note path: exact path, else unique basename/title match.
export function resolveTarget(target) {
  const t = target.replace(/\.md$/i, '');
  const byPath = db.prepare('SELECT path FROM os_vault_notes WHERE path = ? OR path = ?')
    .get(t, `${t}.md`);
  if (byPath) return byPath.path;
  const matches = db.prepare(
    `SELECT path FROM os_vault_notes
      WHERE lower(title) = lower(?) OR lower(path) LIKE '%/' || lower(?) || '.md'
      LIMIT 2`
  ).all(t, t);
  return matches.length === 1 ? matches[0].path : null;
}

/** Full scan: index changed files, drop deleted ones. Returns counts. */
export function scanVault(vaultPath) {
  const started = Date.now();
  const seen = new Set();
  let indexed = 0;
  for (const abs of walkVault(vaultPath)) {
    const rel = relPath(vaultPath, abs);
    seen.add(rel);
    if (indexFile(vaultPath, abs) === 'indexed') indexed++;
  }
  const known = db.prepare('SELECT path FROM os_vault_notes').all();
  let removed = 0;
  for (const row of known) {
    if (!seen.has(row.path)) { removeNote(row.path); removed++; }
  }
  // Second link pass: targets that resolve only once their note is indexed.
  const unresolved = db.prepare('SELECT src, dst FROM os_vault_links WHERE resolved = 0').all();
  for (const l of unresolved) {
    const r = resolveTarget(l.dst);
    if (r) {
      db.prepare('DELETE FROM os_vault_links WHERE src = ? AND dst = ?').run(l.src, l.dst);
      db.prepare('INSERT OR IGNORE INTO os_vault_links (src, dst, resolved) VALUES (?,?,1)')
        .run(l.src, r);
    }
  }
  const stats = status();
  emit({
    source: 'vault', kind: 'vault.scanned', actor: 'system',
    payload: { indexed, removed, notes: stats.notes, ms: Date.now() - started },
  });
  return { indexed, removed, ...stats };
}

// ---- embedding queue ------------------------------------------------------------

export function scheduleEmbedQueue() {
  if (!state.ready || state.queueRunning) return;
  state.queueRunning = true;
  setImmediate(runEmbedQueue);
}

async function runEmbedQueue() {
  let progressed = false;
  try {
    if (!(await embedderReady())) {
      console.warn(
        `[os/vault] embedder unavailable — vectors skipped (FTS still works): ${await embedderError()}`
      );
      return;
    }
    for (;;) {
      const batch = db.prepare(
        'SELECT id, text FROM os_vault_chunks WHERE embedded = 0 LIMIT 16'
      ).all();
      if (!batch.length) break;
      const vectors = await embed(batch.map((b) => b.text));
      const ins = db.prepare(
        'INSERT OR REPLACE INTO os_vault_vec (rowid, embedding) VALUES (?, ?)'
      );
      const mark = db.prepare('UPDATE os_vault_chunks SET embedded = 1 WHERE id = ?');
      for (let i = 0; i < batch.length; i++) {
        ins.run(BigInt(batch[i].id), JSON.stringify(Array.from(vectors[i])));
        mark.run(batch[i].id);
      }
      progressed = true;
      await new Promise((r) => setImmediate(r)); // stay off the event loop's throat
    }
  } catch (e) {
    console.warn('[os/vault] embed queue error:', e.message);
  } finally {
    state.queueRunning = false;
    // Re-arm only after a productive run: chunks that arrived while we were
    // busy get drained, but a dead embedder doesn't respin this forever —
    // without the `progressed` guard, an unavailable embedder made this
    // finally-block self-schedule in a tight setImmediate loop.
    if (progressed) {
      const left = db.prepare('SELECT COUNT(*) c FROM os_vault_chunks WHERE embedded = 0').get().c;
      if (left > 0) scheduleEmbedQueue();
    }
  }
}

export function status() {
  const notes = db.prepare('SELECT COUNT(*) c FROM os_vault_notes').get().c;
  const links = db.prepare('SELECT COUNT(*) c FROM os_vault_links').get().c;
  const chunks = db.prepare('SELECT COUNT(*) c FROM os_vault_chunks').get().c;
  const embedded = db.prepare('SELECT COUNT(*) c FROM os_vault_chunks WHERE embedded = 1').get().c;
  return { notes, links, chunks, embedded, vectors: state.ready, keywords: keywordMode() };
}
