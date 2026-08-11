import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Arkansas DOT (iDriveArkansas / ARDOT).
 *
 * `layers.idrivearkansas.com/cameras.geojson` lists ~549 cameras. The live HLS
 * is the stable feed `actis.idrivearkansas.com/.../cameras/feed/{id}.m3u8`, which
 * 302-redirects to a fresh token'd Wowza (worldssl) playlist on each request —
 * but it 403s unless the Referer is the public site `idrivearkansas.com`. The
 * browser can't send that Referer, so the stream is served THROUGH the OSIRIS
 * HLS proxy, which sets the right Referer per host (see hls/route.ts refererFor)
 * and follows the 302. No API key.
 */
const GEOJSON = 'https://layers.idrivearkansas.com/cameras.geojson';
const FEED_BASE = 'https://actis.idrivearkansas.com/index.php/api/cameras/feed/';
const proxify = (u: string) => `/api/osiris/cctv/hls?url=${encodeURIComponent(u)}`;

export async function fetchArkansasCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(GEOJSON, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = await res.json();
    for (const f of (data?.features || [])) {
      const p = f?.properties || {};
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lng, lat] = coords;
      if (!lat || !lng || p.id == null) continue;
      if (p.status && String(p.status).toLowerCase() !== 'online') continue;
      cams.push({
        id: `ardot-${p.id}`,
        lat, lng,
        name: (p.name || p.description || 'iDrive Arkansas Camera').trim(),
        city: p.route ? `Route ${p.route}` : 'Arkansas',
        country: 'US',
        // Served via the proxy (Referer gate); it is already an .m3u8 URL so the
        // live-video filter keeps it.
        stream_url: proxify(`${FEED_BASE}${p.id}.m3u8`),
        stream_type: 'hls',
        external_url: 'https://www.idrivearkansas.com/',
        source: 'ARDOT iDrive',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
