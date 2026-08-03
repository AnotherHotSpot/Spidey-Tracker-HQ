import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Maryland CCTV Cameras (MDOT SHA / CHART)
 * Source: https://chart.maryland.gov — ~550 statewide cameras, NO API KEY.
 *
 * The page at /TrafficCameras/GetTrafficCameras is HTML, not data; it loads its
 * cameras from the CHART export service below (found in that page's `jsonUrl`).
 *
 * Unlike the 511 platforms, CHART hands back one flat array with everything
 * needed — coordinates, health flags, and the streaming host per camera:
 *   • snapshot: /wwwroot/thumbnails/{id}.jpg on chart.maryland.gov
 *   • live HLS: https://{cctvIp}/rtplive/{id}/playlist.m3u8
 * That HLS pattern is lifted from CHART's own player page (Video/GetVideo/{id}),
 * and `cctvIp` varies per camera (strmr3/strmr5/strmr10), so it must come from
 * the record rather than being hardcoded.
 */

const BASE = 'https://chart.maryland.gov';
const DATA_URL = 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do';

// Maryland bounding box with margin. CHART carries a few cameras just over the
// DC/VA/PA lines; the box keeps the layer honest to its label.
const MD_BOUNDS = { minLat: 37.8, maxLat: 39.9, minLng: -79.7, maxLng: -74.8 };

/** One record from getCameraMapDataJSON.do (only the fields we consume). */
export interface MdCameraRecord {
  id?: string;
  name?: string | null;
  description?: string | null;
  lat?: number;
  lon?: number;
  cctvIp?: string | null;
  commMode?: string | null;
  opStatus?: string | null;
  publicVideoURL?: string | null;
  routeNumber?: number | null;
  routePrefix?: string | null;
  cameraCategories?: string[] | null;
}

/** Map a raw record to a CctvCamera, or null if it should be skipped. */
export function mapMdRecord(rec: MdCameraRecord): CctvCamera | null {
  if (!rec || typeof rec.id !== 'string' || !rec.id) return null;

  const { lat, lon } = rec;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (
    (lat as number) < MD_BOUNDS.minLat || (lat as number) > MD_BOUNDS.maxLat ||
    (lon as number) < MD_BOUNDS.minLng || (lon as number) > MD_BOUNDS.maxLng
  ) {
    return null;
  }

  // Drop cameras the agency itself reports as down — they would render as dead
  // pins with a broken image.
  if (rec.commMode && rec.commMode.toUpperCase() !== 'ONLINE') return null;

  // The streaming host differs per camera, so an absent cctvIp means no stream
  // rather than a guessable one.
  const hls = rec.cctvIp
    ? `https://${rec.cctvIp}/rtplive/${rec.id}/playlist.m3u8`
    : undefined;

  const name = rec.description?.trim() || rec.name?.trim() || 'CHART Traffic Camera';

  return {
    id: `mdot-${rec.id}`,
    lat: lat as number,
    lng: lon as number,
    name,
    city: rec.cameraCategories?.[0]?.trim() || 'Maryland',
    country: 'US',
    feed_url: `${BASE}/wwwroot/thumbnails/${rec.id}.jpg`,
    stream_url: hls,
    stream_type: hls ? 'hls' : 'jpg',
    external_url: rec.publicVideoURL || `${BASE}/TrafficCameras/GetTrafficCameras`,
    source: 'MDOT SHA CHART',
  };
}

export async function fetchMarylandCameras(): Promise<CctvCamera[]> {
  try {
    const res = await stealthFetch(DATA_URL, {
      signal: AbortSignal.timeout(20000),
      headers: {
        Accept: 'application/json',
        // The export service is picky about being called out of context.
        Referer: `${BASE}/TrafficCameras/GetTrafficCameras`,
      },
    });
    if (!res.ok) return [];

    const body = await res.json();
    const rows: MdCameraRecord[] = Array.isArray(body?.data) ? body.data : [];

    const seen = new Map<string, CctvCamera>();
    for (const rec of rows) {
      const cam = mapMdRecord(rec);
      if (cam && rec.id) seen.set(rec.id, cam);
    }
    return [...seen.values()];
  } catch {
    return [];
  }
}
