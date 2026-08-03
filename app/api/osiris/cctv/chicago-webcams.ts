import type { CctvCamera } from './types';

/**
 * OSIRIS — curated LIVE VIDEO webcams for Chicago.
 *
 * WHY THIS EXISTS: Chicago's DOT agencies (IDOT, Illinois Tollway) publish only
 * refreshing JPEG snapshots — their Gateway camera API has no video field at all,
 * and there is no skyvdn/Iteris deployment for Illinois the way there is for NY,
 * MD and SC. See ./chicago.ts for that snapshot layer. So the only genuine live
 * *motion video* of Chicago comes from public broadcast webcams, which is what
 * this file is: a small hand-checked set, not an agency feed.
 *
 * EVERY ENTRY WAS VERIFIED LIVE, not taken from a webcam directory. Listings
 * advertise cams as "24/7 live" long after they go dark. `scripts/verify-chicago-
 * webcams.mjs` resolves each id and asserts YouTube's own `isLive` marker; run it
 * if a tile ever shows "stream offline". That check rejected 5 of 6 first-guess
 * channels, and a search-based pass surfaced live streams for New Orleans, Las
 * Vegas, Venice Beach, Milwaukee and LaPorte County plus a music channel and
 * temporary storm coverage — all correctly excluded.
 *
 * PRIVACY: these are third-party embeds. Playing one connects the renderer to
 * YouTube, which sees this machine's IP — the same trade-off as the rest of the
 * CCTV layer's iframe cameras.
 *
 * Coordinates are the camera's vantage point, approximate to a block or so.
 */

interface CuratedCam {
  id: string;
  /** YouTube video id, verified live. */
  videoId: string;
  name: string;
  lat: number;
  lng: number;
  operator: string;
}

const CAMS: CuratedCam[] = [
  {
    id: 'lakefront',
    videoId: 'RE8AufGLrT4',
    name: 'Chicago Lakefront — Lake Shore Drive, Playpen & skyline (4K)',
    // North Avenue Beach / Playpen anchorage, looking south down the lakefront.
    lat: 41.9105, lng: -87.6265,
    operator: 'Lakefront Live',
  },
  {
    id: 'skydeck',
    videoId: 'O0UGT7AT3aw',
    name: 'Willis Tower Skydeck — downtown skyline',
    lat: 41.8789, lng: -87.6359,
    operator: 'EarthCam',
  },
  {
    id: 'powerhouse',
    videoId: '6M6rK0ssjYg',
    name: 'C&NW Power House — West Loop rail corridor (east view)',
    lat: 41.8875, lng: -87.6425,
    operator: 'Steel Highway',
  },
  {
    id: 'midway-streamtime',
    videoId: '67BCsiW-1Io',
    name: 'Midway Airport — runway approach (4K)',
    lat: 41.7868, lng: -87.7522,
    operator: 'StreamTime LIVE',
  },
  {
    id: 'midway-earthcam',
    videoId: '0ZzPWoeZzuI',
    name: 'Midway Airport — airfield',
    // Offset slightly from the StreamTime cam so the two do not stack into one
    // pin at the same coordinates.
    lat: 41.7885, lng: -87.7495,
    operator: 'EarthCam',
  },
];

/**
 * Synchronous by design — this is a curated constant, not a fetch. Kept async to
 * match the CctvCamera fetcher signature the region map expects.
 */
export async function fetchChicagoWebcams(): Promise<CctvCamera[]> {
  return CAMS.map((c) => ({
    id: `chi-webcam-${c.id}`,
    lat: c.lat,
    lng: c.lng,
    name: c.name,
    city: 'Chicago',
    country: 'US',
    // nocookie + muted autoplay: browsers block audible autoplay, and a muted
    // start is what makes the tile actually begin playing.
    stream_url: `https://www.youtube-nocookie.com/embed/${c.videoId}?autoplay=1&mute=1`,
    stream_type: 'iframe',
    external_url: `https://www.youtube.com/watch?v=${c.videoId}`,
    source: `Live Webcam / ${c.operator}`,
  }));
}
