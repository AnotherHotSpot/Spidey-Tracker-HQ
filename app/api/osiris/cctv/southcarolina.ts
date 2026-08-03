import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — South Carolina CCTV Cameras (SCDOT / 511SC)
 * Source: the Iteris ATIS CDN behind 511sc.org — a plain GeoJSON, no API key.
 *
 * Found by reading 511sc.org's page for its data sources (the same technique
 * that turned up Maryland's endpoint); the site itself is an SPA that gives
 * nothing away from its URL shape.
 *
 * Richest feed of the US sources so far: each camera carries both a snapshot
 * (`image_url`) and a browser-playable HLS stream (`https_url`), alongside
 * rtmp/rtsp/clsps variants that are no use in a browser and are ignored.
 *
 * NOTE: the per-state subdomain (`sc.cdn.iteris-atis.com`) does NOT generalise —
 * probing the same path for 30 other state codes found no other deployments.
 */

const DATA_URL = 'https://sc.cdn.iteris-atis.com/geojson/icons/metadata/icons.cameras.geojson';

// South Carolina bounding box with margin, to drop mis-geocoded rows.
const SC_BOUNDS = { minLat: 31.9, maxLat: 35.3, minLng: -83.5, maxLng: -78.3 };

interface ScFeature {
  geometry?: { type?: string; coordinates?: [number, number] } | null;
  properties?: {
    id?: string | number;
    name?: string | null;
    description?: string | null;
    route?: string | null;
    direction?: string | null;
    jurisdiction?: string | null;
    https_url?: string | null;
    image_url?: string | null;
    active?: boolean | number | string | null;
    problem_stream?: boolean | number | string | null;
  } | null;
}

/** The feed uses a mix of booleans, 0/1 and strings for its flags. */
const truthy = (v: unknown): boolean =>
  v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';

export function mapScFeature(f: ScFeature): CctvCamera | null {
  const p = f?.properties;
  const coords = f?.geometry?.coordinates;
  if (!p || !Array.isArray(coords) || coords.length < 2) return null;

  const [lng, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (
    lat < SC_BOUNDS.minLat || lat > SC_BOUNDS.maxLat ||
    lng < SC_BOUNDS.minLng || lng > SC_BOUNDS.maxLng
  ) {
    return null;
  }

  // Skip cameras SCDOT itself flags as down — they would render as dead pins.
  // `active` is absent on some rows, so only an explicit false is disqualifying.
  if (p.active !== undefined && p.active !== null && !truthy(p.active)) return null;
  if (truthy(p.problem_stream)) return null;

  const id = String(p.id ?? p.name ?? '').trim();
  if (!id) return null;

  // https_url is the browser-playable HLS; rtmp/rtsp/clsps are not.
  const hls = p.https_url && /\.m3u8(\?|$)/i.test(p.https_url) ? p.https_url : undefined;
  const snapshot = p.image_url || undefined;

  // `description` is the human location ("I-77 S @ MM 4.9"); `name` is a number.
  const label = p.description?.trim() || p.route?.trim() || 'SCDOT Traffic Camera';

  return {
    id: `scdot-${id}`,
    lat,
    lng,
    name: label,
    city: p.jurisdiction?.trim() || 'South Carolina',
    country: 'US',
    feed_url: snapshot,
    stream_url: hls,
    stream_type: hls ? 'hls' : 'jpg',
    external_url: 'https://www.511sc.org/',
    source: 'SCDOT 511SC',
  };
}

export async function fetchSouthCarolinaCameras(): Promise<CctvCamera[]> {
  try {
    const res = await stealthFetch(DATA_URL, {
      signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];

    const body = await res.json();
    const feats: ScFeature[] = Array.isArray(body?.features) ? body.features : [];

    const seen = new Map<string, CctvCamera>();
    for (const f of feats) {
      const cam = mapScFeature(f);
      if (cam) seen.set(cam.id, cam);
    }
    return [...seen.values()];
  } catch {
    return [];
  }
}
