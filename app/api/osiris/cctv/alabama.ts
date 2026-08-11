import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Alabama ALGO Traffic (ALDOT).
 *
 * `api.algotraffic.com/v4.0/Cameras` returns ~660 cameras, each with a direct
 * HLS stream in `playbackUrls.hls` (Wowza CDN, cdn3.wowza.com) + lat/lng. No key.
 */
const ENDPOINT = 'https://api.algotraffic.com/v4.0/Cameras';

export async function fetchAlabamaCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    for (const c of (Array.isArray(data) ? data : [])) {
      const loc = c.location || {};
      const lat = loc.latitude, lng = loc.longitude;
      const hls = c.playbackUrls?.hls;
      if (!lat || !lng || !hls || !/\.m3u8(\?|$)/i.test(hls)) continue;
      const road = loc.displayRouteDesignator || '';
      const cross = loc.displayCrossStreet || '';
      cams.push({
        id: `aldot-${c.id}`,
        lat, lng,
        name: [road, cross].filter(Boolean).join(' @ ') || 'ALGO Camera',
        city: loc.city || loc.county || 'Alabama',
        country: 'US',
        feed_url: (c.snapshotImageUrl || '').trim() || undefined,
        stream_url: hls,
        stream_type: 'hls',
        external_url: 'https://algotraffic.com/',
        source: 'ALDOT ALGO Traffic',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
