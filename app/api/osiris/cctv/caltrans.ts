import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — Caltrans (California DOT) cameras.
 *
 * The CHhighway/CCTV ArcGIS FeatureServer carries ~2,900 cameras statewide, and
 * — the part the old inline adapter missed — ~1,960 of them expose a live HLS
 * stream in the `streamingVideoURL` field (the `wzmedia.dot.ca.gov` edge, which
 * serves `Access-Control-Allow-Origin: *`, so hls.js plays it directly with no
 * proxy). The old code only read `currentImageURL` (a JPEG snapshot), so under
 * the live-video-only filter California contributed *nothing*. This reads the
 * video field first and falls back to the snapshot.
 *
 * The service caps a response at 2,000 rows and sets `exceededTransferLimit`, so
 * the whole set is paged with `resultOffset`.  No API key.
 */
const SERVICE =
  'https://caltrans-gis.dot.ca.gov/arcgis/rest/services/CHhighway/CCTV/FeatureServer/0/query';
const PAGE = 2000;
const MAX_PAGES = 4; // safety bound (~8,000 rows) against a runaway total

const OUT_FIELDS = [
  'OBJECTID', 'streamingVideoURL', 'currentImageURL', 'inService',
  'latitude', 'longitude', 'locationName', 'nearbyPlace', 'county', 'district',
].join(',');

export async function fetchCaltransCameras(): Promise<CctvCamera[]> {
  const cams: CctvCamera[] = [];
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const url =
        `${SERVICE}?where=1%3D1&outFields=${encodeURIComponent(OUT_FIELDS)}` +
        `&returnGeometry=false&resultOffset=${page * PAGE}&resultRecordCount=${PAGE}&f=json`;
      const res = await stealthFetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) break;
      const data = await res.json();
      const feats: any[] = data?.features || [];
      for (const f of feats) {
        const p = f.attributes || {};
        const lat = p.latitude, lng = p.longitude;
        if (!lat || !lng) continue;
        // inService is a string 'true'/'false' on this service.
        if (String(p.inService).toLowerCase() === 'false' || p.inService === 0) continue;
        const video = (p.streamingVideoURL || '').trim();
        const snap = (p.currentImageURL || '').trim();
        const isHls = /\.m3u8(\?|$)/i.test(video);
        if (!isHls && !snap) continue;
        cams.push({
          id: `caltrans-${p.OBJECTID}`,
          lat, lng,
          name: p.locationName || p.nearbyPlace || 'Caltrans Camera',
          city: p.nearbyPlace || p.county || 'California',
          country: 'US',
          feed_url: snap || undefined,
          stream_url: isHls ? video : undefined,
          stream_type: isHls ? 'hls' : 'jpg',
          source: 'Caltrans',
        });
      }
      if (!data.exceededTransferLimit || feats.length < PAGE) break;
    }
  } catch { /* return whatever paged in before the failure */ }
  return cams;
}
