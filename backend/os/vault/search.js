// Hybrid vault retrieval: FTS5 keyword match + sqlite-vec KNN, fused with
// reciprocal-rank fusion at note level. Pure vector search misses project
// names and jargon; pure keywords miss paraphrase — the fusion catches both.
import { db } from '../db.js';
import { embed } from './embedder.js';
import { vectorsEnabled } from './store.js';

const RRF_K = 60;

function ftsRank(query, limit = 20) {
  try {
    return db.prepare(
      `SELECT path, snippet(os_vault_fts, 2, '»', '«', ' … ', 12) AS snip
         FROM os_vault_fts WHERE os_vault_fts MATCH ? ORDER BY rank LIMIT ?`
    ).all(ftsQuery(query), limit);
  } catch {
    return []; // syntax chars the FTS parser rejects — vector leg still runs
  }
}

// Quote each term so user text can't hit FTS5 operators.
const ftsQuery = (q) =>
  q.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '')}"`).join(' ');

async function vecRank(query, limit = 20) {
  if (!vectorsEnabled()) return [];
  try {
    const [qv] = await embed([query]);
    const rows = db.prepare(
      `SELECT c.path, c.text, v.distance
         FROM os_vault_vec v JOIN os_vault_chunks c ON c.id = v.rowid
        WHERE v.embedding MATCH ? AND v.k = ?
        ORDER BY v.distance`
    ).all(JSON.stringify(Array.from(qv)), BigInt(limit));
    // best chunk per note
    const best = new Map();
    for (const r of rows) if (!best.has(r.path)) best.set(r.path, r);
    return [...best.values()];
  } catch (e) {
    console.warn('[os/vault] vector search failed:', e.message);
    return [];
  }
}

export async function hybridSearch(query, k = 6) {
  const [fts, vec] = [ftsRank(query), await vecRank(query)];
  const scores = new Map(); // path -> { score, snip }
  fts.forEach((r, i) => {
    const s = scores.get(r.path) ?? { score: 0, snip: null };
    s.score += 1 / (RRF_K + i + 1);
    s.snip = s.snip ?? r.snip;
    scores.set(r.path, s);
  });
  vec.forEach((r, i) => {
    const s = scores.get(r.path) ?? { score: 0, snip: null };
    s.score += 1 / (RRF_K + i + 1);
    s.snip = s.snip ?? r.text.slice(0, 220);
    scores.set(r.path, s);
  });

  const ranked = [...scores.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, k);

  const noteStmt = db.prepare('SELECT path, title, tags_json FROM os_vault_notes WHERE path = ?');
  return ranked.map(([p, s]) => {
    const note = noteStmt.get(p) ?? { path: p, title: p, tags_json: '[]' };
    return {
      path: p,
      title: note.title,
      tags: JSON.parse(note.tags_json || '[]'),
      snippet: s.snip,
      score: Math.round(s.score * 1000) / 1000,
    };
  });
}

/** One-hop neighborhood: inbound + outbound resolved links for a note. */
export function neighbors(notePath) {
  const out = db.prepare(
    `SELECT l.dst AS path, n.title FROM os_vault_links l
       LEFT JOIN os_vault_notes n ON n.path = l.dst
      WHERE l.src = ? AND l.resolved = 1`
  ).all(notePath);
  const inn = db.prepare(
    `SELECT l.src AS path, n.title FROM os_vault_links l
       LEFT JOIN os_vault_notes n ON n.path = l.src
      WHERE l.dst = ? AND l.resolved = 1`
  ).all(notePath);
  return {
    outbound: out.map((r) => ({ path: r.path, title: r.title ?? r.path })),
    inbound: inn.map((r) => ({ path: r.path, title: r.title ?? r.path })),
  };
}

/** The search_vault tool's shape: hits plus each hit's one-hop neighborhood. */
export async function searchWithNeighborhood(query, k = 5) {
  const hits = await hybridSearch(query, k);
  return hits.map((h) => ({ ...h, neighbors: neighbors(h.path) }));
}
