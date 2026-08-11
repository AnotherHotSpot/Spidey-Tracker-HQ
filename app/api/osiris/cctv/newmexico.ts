import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — New Mexico DOT (NMRoads).
 *
 * `servicev4.nmroads.com/RealMapWAR/GetCameraInfo` is JSONP — it returns
 * `cb({ cameraInfo:[ ... ] })`. Each record with `stream` has a Wowza HLS at
 * `http://video.nmroads.com:1935/nmroads/{sdpFileHighRes}/playlist.m3u8`
 * (`sdpFileHighRes` already ends in `.stream`). CORS is `*` and the stream is
 * stable/untokenized. It IS http-on-:1935, so on an https page it would be
 * mixed content — the viewer's proxy fallback (host allowlisted) handles that.
 */
const ENDPOINT = 'https://servicev4.nmroads.com/RealMapWAR/GetCameraInfo?callback=cb';

export async function fetchNewMexicoCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    const res = await stealthFetch(ENDPOINT, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    let text = await res.text();
    // Strip the JSONP wrapper: cb({...});
    text = text.replace(/^[^([{]*\(/, '').replace(/\);?\s*$/, '');
    const data = JSON.parse(text);
    const rows: any[] = data?.cameraInfo || (Array.isArray(data) ? data : []);
    for (const c of rows) {
      const lat = c.lat, lng = c.lon;
      const sdp = (c.sdpFileHighRes || c.sdpFileMedRes || c.sdpFileLowRes || '').trim();
      if (!lat || !lng || !sdp || c.stream === false || c.enabled === false) continue;
      cams.push({
        id: `nmdot-${sdp.replace(/[^a-zA-Z0-9]/g, '-')}`,
        lat, lng,
        name: c.title || 'NMRoads Camera',
        city: c.grouping || 'New Mexico',
        country: 'US',
        feed_url: (c.snapshotFile || '').trim() || undefined,
        stream_url: `http://video.nmroads.com:1935/nmroads/${sdp}/playlist.m3u8`,
        stream_type: 'hls',
        external_url: 'https://nmroads.com/',
        source: 'NMDOT NMRoads',
      });
    }
  } catch { /* return whatever parsed */ }
  return cams;
}
