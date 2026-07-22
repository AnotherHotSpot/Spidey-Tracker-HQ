// Brain retrieval — the loop-closing half. Feeds the top-k relevant memories
// into every agent turn (context.js) and backs the recall() tool. Hybrid:
// cosine over cached item embeddings blended with keyword overlap, then
// confidence-weighted. Brain items are few (tens), so we score in JS.
import { activeFacts, activePatterns } from './store.js';
import { embed } from '../vault/embedder.js';
import { getOsConfig } from '../config.js';

function items() {
  return [
    ...activeFacts().map((f) => ({ kind: 'fact', ...f })),
    ...activePatterns().map((p) => ({ kind: 'pattern', ...p })),
  ];
}

const cosine = (a, b) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i] * b[i];
  return d; // both are L2-normalized
};

const keywordScore = (q, text) => {
  const qs = new Set(q.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  if (!qs.size) return 0;
  const ts = new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  let hit = 0;
  for (const w of qs) if (ts.has(w)) hit++;
  return hit / qs.size;
};

/** Rank brain items against a query utterance. */
export async function retrieveBrain(query, k = 6) {
  const all = items();
  if (!all.length) return [];
  let qv = null;
  try { [qv] = await embed([query]); } catch { /* fall back to keywords only */ }

  const scored = all.map((it) => {
    let sim = 0;
    if (qv && it.embedding) {
      try { sim = cosine(qv, JSON.parse(it.embedding)); } catch { sim = 0; }
    }
    const kw = keywordScore(query, it.text);
    // blend semantic + keyword, then weight by the belief's confidence
    const relevance = (qv ? 0.7 * sim : 0) + 0.3 * kw + (qv ? 0 : 0.4 * kw);
    return { ...it, _score: relevance * (0.5 + 0.5 * it.confidence) };
  });

  return scored.sort((a, b) => b._score - a._score).slice(0, k);
}

/**
 * The block injected into build_system_prompt's cached prefix. Capped to keep
 * it near ~800 tokens; higher-confidence items first.
 */
export async function brainContextBlock(utterance, maxChars = 3200) {
  const cfg = getOsConfig().brain;
  if (!cfg.enabled) return '';
  const hits = await retrieveBrain(utterance || '', cfg.feed_forward_items);
  if (!hits.length) return '';
  const lines = [];
  for (const h of hits) {
    const tag = h.kind === 'pattern' ? 'pattern' : 'fact';
    const line = `- (${tag}, ${Math.round(h.confidence * 100)}%) ${h.text}`;
    if (lines.join('\n').length + line.length > maxChars) break;
    lines.push(line);
  }
  return `What you've learned about the user (use it, but defer to fresh tool data if they conflict):\n${lines.join('\n')}`;
}

/** The recall() tool: semantic search over the brain. */
export async function recall(query, k = 6) {
  const hits = await retrieveBrain(query, k);
  return hits.map((h) => ({
    kind: h.kind,
    text: h.text,
    category: h.category,
    confidence: Math.round(h.confidence * 100) / 100,
    evidence: h.evidence,
  }));
}
