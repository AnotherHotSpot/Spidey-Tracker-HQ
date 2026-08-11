import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — West Virginia DOT (WV511).
 *
 * `wv511.org/wsvc/gmap.asmx/buildCamerasJSONjs` returns JavaScript that assigns a
 * global `camera_data = { count, cams:[ { md5, title, start_lat, start_lng,
 * description } ] }`. The live HLS is `vtc1.roadsummary.com/rtplive/{md5}/
 * playlist.m3u8` (CORS `*`). Only entries whose description carries the
 * `STREAMING:1` marker are live video. No API key.
 */
const ENDPOINT = 'https://wv511.org/wsvc/gmap.asmx/buildCamerasJSONjs';

/** Return the balanced `{...}` object literal starting at the first `{` after `from`. */
function extractObject(s: string, from: number): string | null {
  const start = s.indexOf('{', from);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (depth === 0) return s.slice(start, i + 1); }
  }
  return null;
}

export async function fetchWestVirginiaCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const js = await res.text();
    const idx = js.indexOf('camera_data');
    if (idx < 0) return [];
    const blob = extractObject(js, idx);
    if (!blob) return [];
    const data = JSON.parse(blob);
    for (const c of (data?.cams || [])) {
      const lat = parseFloat(c.start_lat), lng = parseFloat(c.start_lng);
      const md5 = (c.md5 || '').trim();
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !md5) continue;
      if (!/STREAMING:1/.test(c.description || '')) continue;   // live-video cams only
      // A nicer name than the bare route: the text before the first tag/span in
      // the description, e.g. "[BER]I-81 @ 0.5".
      const descText = String(c.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      cams.push({
        id: `wvdot-${md5}`,
        lat, lng,
        name: descText.slice(0, 80) || c.title || 'WV511 Camera',
        city: 'West Virginia',
        country: 'US',
        stream_url: `https://vtc1.roadsummary.com/rtplive/${md5}/playlist.m3u8`,
        stream_type: 'hls',
        external_url: 'https://wv511.org/',
        source: 'WVDOT WV511',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
