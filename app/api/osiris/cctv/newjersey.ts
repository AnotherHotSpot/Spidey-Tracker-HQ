import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — New Jersey Turnpike Authority (NJ Turnpike + Garden State Parkway).
 *
 * The camera page embeds an HTML-entity-encoded JSON blob
 * `"initialData":{"cameras":{"turnpike":[…],"parkway":[…]}}`, each camera
 * `{ id, lat, lng, relative_text, video_url }` where `video_url` is a direct HLS
 * playlist on `wink.njta.com` (CORS-clean). ~137 cameras, no API key.
 *
 * (NJDOT's separate 511nj.org is an Angular SPA behind a WAF and is snapshot —
 * this Authority feed is the state's live-video source.)
 */
const PAGE = 'https://www.njta.gov/travel-resources/camera-list/';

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

export async function fetchNewJerseyCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(PAGE, { signal: AbortSignal.timeout(15000), headers: { Accept: 'text/html' } });
    if (!res.ok) return [];
    const html = await res.text();
    const decoded = html.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
    const key = decoded.indexOf('"initialData"');
    if (key < 0) return [];
    const blob = extractObject(decoded, key + '"initialData"'.length);
    if (!blob) return [];
    const groups = JSON.parse(blob)?.cameras || {};
    for (const [group, arr] of Object.entries(groups)) {
      if (!Array.isArray(arr)) continue;
      for (const c of arr as any[]) {
        const lat = c.lat, lng = c.lng;
        const hls = (c.video_url || '').trim();
        if (!lat || !lng || !/\.m3u8(\?|$)/i.test(hls)) continue;
        const road = group === 'parkway' ? 'Garden State Parkway' : 'NJ Turnpike';
        cams.push({
          id: `njta-${group}-${c.id}`,
          lat, lng,
          name: [road, c.relative_text].filter(Boolean).join(' — ') || 'NJ Turnpike Camera',
          city: 'New Jersey',
          country: 'US',
          stream_url: hls,
          stream_type: 'hls',
          external_url: 'https://www.njta.gov/travel-resources/camera-list/',
          source: 'NJ Turnpike Authority',
        });
      }
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
