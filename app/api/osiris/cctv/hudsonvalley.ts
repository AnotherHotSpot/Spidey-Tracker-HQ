import type { CctvCamera } from './types';

/**
 * OSIRIS — curated Hudson Valley river cameras (mid-Hudson, NY).
 *
 * Context: NYSDOT's 511NY already gives ~17 LIVE VIDEO (HLS) cameras across the
 * mid-Hudson corridor — the I-84/I-87 interchange, Walden, Stewart Airport and
 * the Thruway service areas. See ./newyork.ts; that is the real coverage for the
 * region. This file adds the handful of non-DOT river cams that actually resolve
 * to a usable feed, for waterfront views the highway network does not cover.
 *
 * WHAT DID NOT MAKE IT, and why — so nobody re-walks this:
 *   • Shattemuc Yacht Club (Ossining): page exposes no camera URL.
 *   • HDOnTap "Hudson River" (Sleepy Hollow): proprietary player, no extractable
 *     stream; hotlinking it would also be against their terms.
 *   • New Hamburg via worldcam, and meteoblue's mid-Hudson listings: aggregator
 *     directories serving only their own thumbnails, not the live feeds.
 *   • NYS Bridge Authority (Hudson River crossings): publishes no public cameras.
 *   • YouTube live search across the mid-Hudson / Beacon / Stewart Airport area
 *     returned 20 live streams, NONE in the area — all NYC (GWB, Harbor,
 *     Times Square), NJ railcams, or other states entirely.
 *
 * TWO HONEST CAVEATS on what IS here:
 *   1. These are JPEG SNAPSHOTS, not video. The viewer re-polls them every 5s.
 *      For live motion video in the corridor, use the 511NY highway cameras.
 *   2. The feeds are plain HTTP on a bare IP, which is how the club itself
 *      publishes them on its public rivercam page. That means the endpoint can
 *      change without notice and the tiles would go dark; re-check the club page
 *      if that happens. HQ serves over http on loopback, so no mixed-content
 *      block — but these would not load from an https origin.
 *
 * Coordinates are the club's dock area, accurate to roughly a block.
 */

interface RiverCam {
  id: string;
  name: string;
  lat: number;
  lng: number;
  url: string;
  operator: string;
  site: string;
}

const CAMS: RiverCam[] = [
  {
    id: 'pyc-north',
    name: 'Poughkeepsie Yacht Club — Hudson River, looking upriver (north)',
    // Club is on the river at Staatsburg, north of Poughkeepsie.
    lat: 41.8467, lng: -73.9422,
    url: 'http://96.57.87.254:90/live/1/jpeg.jpg',
    operator: 'Poughkeepsie Yacht Club',
    site: 'http://poughkeepsieyachtclub.org/rivercam',
  },
  {
    id: 'pyc-south',
    name: 'Poughkeepsie Yacht Club — Hudson River, looking downriver (south)',
    // Offset a touch so the two do not stack into a single pin.
    lat: 41.8459, lng: -73.9408,
    url: 'http://96.57.87.254:91/live/1/jpeg.jpg',
    operator: 'Poughkeepsie Yacht Club',
    site: 'http://poughkeepsieyachtclub.org/rivercam',
  },
];

/** Curated constant; async only to match the fetcher signature. */
export async function fetchHudsonValleyCameras(): Promise<CctvCamera[]> {
  return CAMS.map((c) => ({
    id: `hv-${c.id}`,
    lat: c.lat,
    lng: c.lng,
    name: c.name,
    city: 'Hudson Valley',
    country: 'US',
    feed_url: c.url,
    stream_type: 'jpg',
    external_url: c.site,
    source: `River Cam / ${c.operator}`,
  }));
}
