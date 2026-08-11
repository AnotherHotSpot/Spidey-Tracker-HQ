import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Missouri DOT (MoDOT Traveler Information).
 *
 * `traveler.modot.org/.../StreamingCams2.json` returns ~880 cameras, each record
 * `{ location, x(lng), y(lat), rtmp, html }` where `html` is the direct HLS
 * playlist (`sfsNN-traveler.modot.mo.gov/rtplive/{id}/playlist.m3u8`). No key.
 */
const ENDPOINT = 'https://traveler.modot.org/timconfig/feed/desktop/StreamingCams2.json';

export async function fetchMissouriCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    for (const c of (Array.isArray(data) ? data : [])) {
      const lat = c.y, lng = c.x;
      const hls = (c.html || '').trim();
      if (!lat || !lng || !/\.m3u8(\?|$)/i.test(hls)) continue;
      cams.push({
        id: `modot-${cams.length}`,
        lat, lng,
        name: c.location || 'MoDOT Camera',
        city: 'Missouri',
        country: 'US',
        stream_url: hls,
        stream_type: 'hls',
        external_url: 'https://traveler.modot.org/map/',
        source: 'MoDOT Traveler',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
