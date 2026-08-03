import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — generic adapter for the IBI / "511" traveler-information platform.
 *
 * A large share of US state DOTs run the same vendor stack, exposing an
 * identical server-side DataTables endpoint:
 *
 *     GET https://{host}/List/GetData/Cameras?query={...}&lang=en
 *
 * Probed live (2026-08-01), 15 states answered it — Florida, Georgia, Utah,
 * New York, Pennsylvania, North Carolina, Nevada, Arizona, Wisconsin, Idaho,
 * New England (ME/NH/VT), Connecticut, Louisiana and Alaska — for ~19,300
 * cameras between them. So this file exists instead of 15 near-identical
 * adapters; see usa511.ts for the per-state table.
 *
 * Two behaviours here are load-bearing and were both learned the hard way on
 * 511NY:
 *
 *   1. **Bounded concurrency.** These hosts return HTTP 500 under a wide
 *      parallel fan-out. Firing all 18 remaining pages of 511NY at once failed
 *      8 of them and silently produced 299 cameras instead of 1,867 — which
 *      looks like a working feed with less data, not like an error. Pages go
 *      through a small pool with staggered retries instead.
 *   2. **The snapshot URL keys on the IMAGE id, not the camera-site id.**
 *      `rec.id` identifies the site; `images[].id` is what `/map/Cctv/{id}`
 *      wants. Using the site id returns a different camera's picture.
 */

const PAGE_SIZE = 100;   // the platform caps each response at 100 rows regardless of `length`
const MAX_PAGES = 60;    // safety bound (~6,000 cameras/state) against a runaway total
const CONCURRENCY = 4;   // these hosts 500 under a wider fan-out — see note above
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 400;
const TIMEOUT_MS = 15000;

export interface Ibi511Bounds {
  minLat: number; maxLat: number; minLng: number; maxLng: number;
}

export interface Ibi511Config {
  /** Bare hostname, e.g. `511ny.org`. */
  host: string;
  /** Prefix for the camera id, e.g. `nysdot`. Must be unique across sources. */
  idPrefix: string;
  /** Human-readable attribution shown in the UI, e.g. `NYSDOT 511NY`. */
  source: string;
  /** Fallback label when a record has no city/county. */
  regionLabel: string;
  /** Bounding box used to drop mis-geocoded and cross-border rows. */
  bounds: Ibi511Bounds;
}

/** One row from /List/GetData/Cameras (only the fields we consume). */
export interface Ibi511Record {
  id: number;
  location?: string | null;
  roadway?: string | null;
  direction?: string | null;
  county?: string | null;
  city?: string | null;
  region?: string | null;
  latLng?: { geography?: { wellKnownText?: string | null } | null } | null;
  images?: Array<{
    id?: number;
    imageUrl?: string | null;
    videoUrl?: string | null;
    blocked?: boolean;
    disabled?: boolean;
    videoDisabled?: boolean;
  }> | null;
}

/** Build the URL-encoded DataTables `query` parameter for a given page. */
export function buildQuery(start: number, length: number): string {
  return encodeURIComponent(JSON.stringify({
    columns: [
      { data: null, name: '' },
      { name: 'sortOrder', s: true },
      { name: 'roadway', s: true },
      { data: 3, name: '' },
    ],
    order: [{ column: 1, dir: 'asc' }],
    start,
    length,
    search: { value: '' },
  }));
}

/** Parse a `POINT (lng lat)` WKT string into coordinates. */
export function parseWkt(wkt?: string | null): { lat: number; lng: number } | null {
  if (!wkt) return null;
  const m = wkt.match(/POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i);
  if (!m) return null;
  const lng = parseFloat(m[1]);
  const lat = parseFloat(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

/** "US 9 SB @ Exit 17" — appending the direction only when it is not implied. */
function buildName(rec: Ibi511Record, fallback: string): string {
  const base = rec.location?.trim() || rec.roadway?.trim() || fallback;
  const dir = rec.direction?.trim();
  if (!dir || dir.toLowerCase() === 'unknown') return base;
  const implied = new RegExp(`\\b(${dir}|${dir.slice(0, 2)})\\b`, 'i').test(base);
  return implied ? base : `${base} (${dir})`;
}

/** Map a raw record to a CctvCamera, or null if it should be skipped. */
export function mapRecord(rec: Ibi511Record, cfg: Ibi511Config): CctvCamera | null {
  if (!rec || typeof rec.id !== 'number') return null;

  const img = (rec.images || []).find((i) => i && !i.blocked && !i.disabled);
  if (!img) return null;

  const coords = parseWkt(rec.latLng?.geography?.wellKnownText);
  if (!coords) return null;

  const { lat, lng } = coords;
  const b = cfg.bounds;
  if (lat < b.minLat || lat > b.maxLat || lng < b.minLng || lng > b.maxLng) return null;

  const base = `https://${cfg.host}`;
  const imageId = typeof img.id === 'number' ? img.id : null;
  const feedUrl = imageId
    ? `${base}/map/Cctv/${imageId}`
    : img.imageUrl
      ? `${base}${img.imageUrl.startsWith('/') ? '' : '/'}${img.imageUrl}`
      : undefined;

  const hls = !img.videoDisabled && img.videoUrl && /\.m3u8(\?|$)/i.test(img.videoUrl)
    ? img.videoUrl
    : undefined;

  return {
    id: `${cfg.idPrefix}-${rec.id}`,
    lat,
    lng,
    name: buildName(rec, `${cfg.regionLabel} Traffic Camera`),
    city: rec.city?.trim() || rec.county?.trim() || cfg.regionLabel,
    country: 'US',
    feed_url: feedUrl,
    stream_url: hls,
    stream_type: hls ? 'hls' : 'jpg',
    external_url: `${base}/map#Camera`,
    source: cfg.source,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function reqInit(): RequestInit {
  return {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
  };
}

/** Fetch one page, retrying on failure. See the concurrency note at the top. */
async function fetchPage(cfg: Ibi511Config, start: number, attempt = 0): Promise<Ibi511Record[]> {
  const url = `https://${cfg.host}/List/GetData/Cameras?query=${buildQuery(start, PAGE_SIZE)}&lang=en`;
  try {
    const res = await stealthFetch(url, reqInit());
    if (res.ok) {
      const data = await res.json();
      return Array.isArray(data?.data) ? data.data : [];
    }
  } catch { /* network hiccup — falls through to the retry */ }

  if (attempt < MAX_RETRIES) {
    await sleep(RETRY_BASE_MS * (attempt + 1) + Math.random() * 250);
    return fetchPage(cfg, start, attempt + 1);
  }
  return [];
}

/** Run page offsets through a fixed-size worker pool. */
async function pooledPages(cfg: Ibi511Config, starts: number[]): Promise<Ibi511Record[][]> {
  const out: Ibi511Record[][] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, starts.length) }, async () => {
    while (cursor < starts.length) {
      const i = cursor++;
      out[i] = await fetchPage(cfg, starts[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Build a fetcher for one IBI/511 deployment. */
export function createIbi511Fetcher(cfg: Ibi511Config): () => Promise<CctvCamera[]> {
  return async function fetchCameras(): Promise<CctvCamera[]> {
    try {
      const firstUrl = `https://${cfg.host}/List/GetData/Cameras?query=${buildQuery(0, PAGE_SIZE)}&lang=en`;
      const firstRes = await stealthFetch(firstUrl, reqInit());
      if (!firstRes.ok) return [];
      const firstData = await firstRes.json();

      const total = Number(firstData?.recordsTotal) || 0;
      // Dedupe on the camera-site id: a site with several images appears once.
      const seen = new Map<number, CctvCamera>();

      const ingest = (rows: Ibi511Record[]) => {
        for (const rec of rows) {
          const cam = mapRecord(rec, cfg);
          if (cam) seen.set(rec.id, cam);
        }
      };

      ingest(Array.isArray(firstData?.data) ? firstData.data : []);

      const starts: number[] = [];
      for (let s = PAGE_SIZE; s < total && s < PAGE_SIZE * MAX_PAGES; s += PAGE_SIZE) starts.push(s);
      for (const rows of await pooledPages(cfg, starts)) ingest(rows);

      return [...seen.values()];
    } catch {
      return [];
    }
  };
}
