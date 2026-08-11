// World-news headlines for the Today view. Plain RSS over HTTPS — no API
// keys, no accounts, no tracking params. This is deliberately the ONLY
// non-agent surface in HQ that reaches the network; everything it sends is a
// bare GET to a public feed, and a failed fetch degrades to the cached (or
// empty) list, never an error page.
//
// Cache lives in the runtime singleton registry (backend/runtime.js) so the
// Next route graph and the server graph share one copy. Refresh model:
//   • first request fetches and caches
//   • within TTL_MS every request is served from cache untouched
//   • past TTL the stale list is served immediately and a background refresh
//     replaces it — the Today poller (5 min) picks the fresh items up next tick
import { singleton } from '../runtime.js';

export const TTL_MS = 10 * 60 * 1000; // refetch feeds at most every 10 min
const FETCH_TIMEOUT_MS = 10000;
const MAX_ITEMS = 24;
const MAX_PER_SOURCE = 8;

// Keyless, stable, world-coverage feeds. Order is only a tie-breaker — items
// interleave by publish time.
const FEEDS = [
  { source: 'BBC',        url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { source: 'Guardian',   url: 'https://www.theguardian.com/world/rss' },
  { source: 'NPR',        url: 'https://feeds.npr.org/1001/rss.xml' },
  { source: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml' },
];

const cache = singleton('news.cache', () => ({
  items: [],        // newest-first, deduped, capped
  fetchedAt: 0,     // ms epoch of the last successful refresh
  refreshing: null, // in-flight refresh promise (dedupes concurrent callers)
  errors: [],       // per-source failure notes from the last refresh
}));

// ---- RSS parsing (pure, unit-tested) ---------------------------------------

const unescapeXml = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .trim();

const stripTags = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function field(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return m ? unescapeXml(m[1]) : '';
}

// Parse one RSS 2.0 document into plain items. Regex, not an XML library —
// feeds are flat <item> lists and this keeps HQ dependency-free. Unparseable
// input just yields [].
export function parseRss(xml, source) {
  const items = [];
  for (const m of String(xml).matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const block = m[0];
    const title = stripTags(field(block, 'title'));
    let link = field(block, 'link');
    if (!link) link = field(block, 'guid'); // some feeds only carry a guid URL
    const pub = field(block, 'pubDate') || field(block, 'dc:date');
    const ts = pub ? Date.parse(pub) : NaN;
    const summary = stripTags(field(block, 'description')).slice(0, 240);
    if (!title || !/^https?:\/\//i.test(link)) continue;
    items.push({
      source,
      title,
      link,
      summary,
      published_at: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
      ts: Number.isFinite(ts) ? ts : 0,
    });
  }
  return items;
}

// Dedupe near-identical headlines across feeds (same story from two wires),
// newest first, per-source cap so one chatty feed can't drown the rest.
export function mergeItems(lists) {
  const seen = new Set();
  const perSource = new Map();
  const out = [];
  const all = lists.flat().sort((a, b) => b.ts - a.ts);
  for (const it of all) {
    const key = it.title.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').slice(0, 80);
    if (seen.has(key)) continue;
    const n = perSource.get(it.source) || 0;
    if (n >= MAX_PER_SOURCE) continue;
    seen.add(key);
    perSource.set(it.source, n + 1);
    out.push(it);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

// ---- fetching ---------------------------------------------------------------

async function fetchFeed({ source, url }) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'user-agent': 'HQ/1.0 (personal dashboard; RSS reader)' },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return parseRss(await res.text(), source);
}

async function refresh() {
  const results = await Promise.allSettled(FEEDS.map(fetchFeed));
  const lists = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') lists.push(r.value);
    else errors.push(`${FEEDS[i].source}: ${r.reason?.message || r.reason}`);
  });
  if (errors.length) console.warn('[news] feed errors:', errors.join(' · '));
  // Every feed down (offline)? keep the previous list rather than blanking it.
  if (lists.length) {
    cache.items = mergeItems(lists);
    cache.fetchedAt = Date.now();
  }
  cache.errors = errors;
}

// Resolve `p`, or give up after `ms` — used so a caller that asks for fresher
// news still can't be parked behind four slow feeds.
const raceDeadline = (p, ms) =>
  Promise.race([p, new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); })]);

// The one public entry point: cached items, refreshing behind the scenes when
// stale. Never throws — worst case is { items: [], ... } while offline.
//
// Options (the Today view passes none and keeps the original behaviour):
//   maxAgeMs — how old the cached list may be before the caller would rather
//              wait for a refresh than be handed stale headlines.
//   waitMs   — how long that wait may last before we serve what we have anyway.
export async function getNews({ maxAgeMs = Infinity, waitMs = FETCH_TIMEOUT_MS } = {}) {
  const age = Date.now() - cache.fetchedAt;
  if (age > Math.min(TTL_MS, maxAgeMs) && !cache.refreshing) {
    cache.refreshing = refresh()
      .catch((e) => console.warn('[news] refresh failed:', e.message))
      .finally(() => { cache.refreshing = null; });
  }
  // Wait only when there is nothing to serve (first hit after boot — the
  // section shouldn't be empty on first paint) or when what we hold is older
  // than this caller tolerates. Otherwise serve stale immediately.
  if (cache.refreshing && (!cache.items.length || age > maxAgeMs)) {
    await raceDeadline(cache.refreshing, waitMs);
  }
  return { items: cache.items, fetched_at: cache.fetchedAt || null, errors: cache.errors };
}

// Shape the cached list for a briefing: optional keyword filter, hard caps,
// summaries clipped short. The agent is meant to give a rundown, not read the
// feed out — so it gets headlines and a one-line gist, never the full item.
export function briefItems(items, { topic = '', limit = 12, now = Date.now() } = {}) {
  const q = String(topic || '').trim().toLowerCase();
  const n = Math.max(1, Math.min(MAX_ITEMS, Number(limit) || 12));
  return items
    .filter((it) => !q || `${it.title} ${it.summary || ''}`.toLowerCase().includes(q))
    .slice(0, n)
    .map((it) => ({
      source: it.source,
      title: it.title,
      gist: (it.summary || '').slice(0, 160),
      hours_ago: it.ts ? Math.round(((now - it.ts) / 3600000) * 10) / 10 : null,
    }));
}
