import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Tennessee DOT (TDOT SmartWay) cameras.
 *
 * TDOT's public open-data endpoint returns ~670 roadway cameras, each with an
 * HLS stream in `httpsVideoUrl` (the same skyvdn.com CDN as NY/SC/GA/FL, so
 * `Access-Control-Allow-Origin: *` and plays directly) plus lat/lng. The apikey
 * below is the public, read-only key TDOT publishes in its own SmartWay site
 * JavaScript — no private credential.
 */
const ENDPOINT =
  'https://www.tdot.tn.gov/opendata/api/public/RoadwayCameras?apikey=8d3b7a82635d476795c09b2c41facc60';

export async function fetchTennesseeCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, {
      signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const rows: any[] = Array.isArray(data) ? data : data?.data || [];
    for (const c of rows) {
      const lat = c?.lat, lng = c?.lng;
      if (!lat || !lng) continue;
      if (c.active === false) continue;
      const hls = (c.httpsVideoUrl || c.httpVideoUrl || '').trim();
      if (!/\.m3u8(\?|$)/i.test(hls)) continue;
      cams.push({
        id: `tdot-${c.id}`,
        lat, lng,
        name: c.title || c.description || 'TDOT Camera',
        city: c.jurisdiction || c.location || 'Tennessee',
        country: 'US',
        feed_url: (c.thumbnailUrl || '').trim() || undefined,
        stream_url: hls,
        stream_type: 'hls',
        external_url: 'https://smartway.tn.gov/traffic',
        source: 'TDOT SmartWay',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
