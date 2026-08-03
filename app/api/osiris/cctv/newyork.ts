import { createIbi511Fetcher } from './ibi511';

/**
 * OSIRIS — New York State CCTV Cameras (NYSDOT / 511ny.org)
 *
 * ~1,870 statewide cameras, most with live HLS. NO API KEY.
 *
 * This was the first IBI/511 adapter written, and everything general about it —
 * the DataTables paging, the bounded-concurrency fetch (these hosts 500 under a
 * wide fan-out), the WKT parsing, and the fact that snapshot URLs key on
 * `images[].id` rather than the camera-site `id` — now lives in ./ibi511.ts and
 * is shared with the other 12 states in ./usa511.ts. All that is left here is
 * the configuration.
 *
 * New York is kept as its own module rather than folded into usa511.ts because
 * it is the home-state feed and gets an explicit viewport rule in route.ts.
 */
export const fetchNewYorkCameras = createIbi511Fetcher({
  host: '511ny.org',
  idPrefix: 'nysdot',
  source: 'NYSDOT 511NY',
  regionLabel: 'New York',
  // Generous box: 511NY carries a few cameras from neighbouring agencies, and
  // this keeps the layer honest to what the label claims.
  bounds: { minLat: 40.4, maxLat: 45.1, minLng: -80.0, maxLng: -71.7 },
});
