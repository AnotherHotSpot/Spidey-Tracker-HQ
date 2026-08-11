import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Virginia DOT (VDOT) 511 cameras.
 *
 * `511.vdot.virginia.gov/services/map/array/cameras` returns a GeoJSON array of
 * ~1,670 cameras, EVERY one carrying a live HLS stream in `properties.https_url`
 * (the `*.vdotcameras.com` edge, `Access-Control-Allow-Origin: *`, so hls.js
 * plays it directly). No API key. Snapshot thumbnail is `image_url`.
 */
const ENDPOINT = 'https://511.vdot.virginia.gov/services/map/array/cameras';

export async function fetchVirginiaCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    for (const feat of (data?.data || data?.features || [])) {
      const p = feat?.properties || {};
      const coords = feat?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lng, lat] = coords;
      if (!lat || !lng) continue;
      if (p.active === false) continue;
      const hls = (p.https_url || '').trim();
      if (!/\.m3u8(\?|$)/i.test(hls)) continue;
      cams.push({
        id: `vdot-${p.id || p.guid}`,
        lat, lng,
        name: p.description || 'VDOT Camera',
        city: p.jurisdiction || 'Virginia',
        country: 'US',
        feed_url: (p.image_url || '').trim() || undefined,
        stream_url: hls,
        stream_type: 'hls',
        external_url: 'https://511.vdot.virginia.gov/',
        source: 'VDOT 511',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
