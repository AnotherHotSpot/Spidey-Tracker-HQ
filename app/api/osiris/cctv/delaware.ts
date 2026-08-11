import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Delaware DOT (DelDOT) cameras.
 *
 * `tmc.deldot.gov/json/videocamera.json` returns ~360 video cameras, each with
 * a set of stream URLs; `urls.m3u8s` is the HTTPS HLS playlist on
 * `video.deldot.gov` (`Access-Control-Allow-Origin: *`, plays directly). No key.
 */
const ENDPOINT = 'https://tmc.deldot.gov/json/videocamera.json';

export async function fetchDelawareCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data = await res.json();
    for (const c of (data?.videoCameras || [])) {
      const lat = c?.lat, lng = c?.lon;
      if (!lat || !lng) continue;
      if (c.enabled === false || (c.status && String(c.status).toLowerCase() !== 'active')) continue;
      const hls = (c?.urls?.m3u8s || c?.urls?.m3u8 || '').trim();
      if (!/\.m3u8(\?|$)/i.test(hls)) continue;
      cams.push({
        id: `deldot-${c.id}`,
        lat, lng,
        name: c.title || 'DelDOT Camera',
        city: c.county ? `${c.county} County` : 'Delaware',
        country: 'US',
        stream_url: hls,
        stream_type: 'hls',
        external_url: 'https://deldot.gov/',
        source: 'DelDOT',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
