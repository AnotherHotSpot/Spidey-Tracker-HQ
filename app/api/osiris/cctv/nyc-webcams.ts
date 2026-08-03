import type { CctvCamera } from './types';

/**
 * OSIRIS — curated LIVE VIDEO webcams for New York City.
 *
 * Companion to ./chicago-webcams.ts, same discipline: every entry was resolved
 * and checked against YouTube's own `isLive` marker by
 * `scripts/verify-nyc-webcams.mjs`, not taken from a webcam directory. Run that
 * script if a tile ever reads "stream offline", and keep this list in step with
 * its id list.
 *
 * A search pass returned 72 candidates; 36 were genuinely live; these 24 are the
 * ones that are actually FIXED CAMERAS. Deliberately excluded even though live:
 *   • walking-tour streams (a phone being carried around Manhattan — the view is
 *     never the same place twice, so it cannot sit on a map pin);
 *   • a rotating "USA cities" montage that is only sometimes in New York;
 *   • broadcast news channels (ABC7, News 12) — live TV, not a camera;
 *   • a stream whose title carries a specific date, which will go dark tomorrow;
 *   • the Hamptons.com cams (Sag Harbor / Shelter Island) — real fixed cameras,
 *     but ~100 miles east on Long Island, not "NYC area" in any useful sense.
 *
 * PRIVACY: third-party embeds. Playing one connects the renderer to YouTube,
 * which sees this machine's IP — same trade-off as every other iframe camera in
 * the CCTV layer.
 *
 * Coordinates are the camera's vantage point, accurate to roughly a block, and
 * nudged apart where several cameras share a corner (Times Square) so they do
 * not collapse into a single map pin.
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
  // ── Times Square cluster ──
  { id: 'ts-24-7', videoId: 'VGnFLdQW39A', name: 'Times Square — streets & skyline (24/7)', lat: 40.7581, lng: -73.9855, operator: 'NYC Live Cam' },
  { id: 'ts-north', videoId: 'JQ_jwk_7OVE', name: 'Times Square North (4K)', lat: 40.7597, lng: -73.9847, operator: 'EarthCam' },
  { id: 'ts-crossroads', videoId: 'z-jYdOIKcTQ', name: 'Times Square Crossroads', lat: 40.7569, lng: -73.9862, operator: 'EarthCam' },
  { id: 'ts-duffy', videoId: 'pv-2pVViNwc', name: 'Times Square — Duffy Square (4K)', lat: 40.7590, lng: -73.9843, operator: 'Times Square Live' },
  { id: 'ts-1560', videoId: 'VXo0VqVcbK4', name: 'Times Square — 1560 Broadway', lat: 40.7604, lng: -73.9838, operator: 'Times Square Live' },
  { id: 'ts-1540', videoId: 'o3Zy7MxvXE4', name: 'Times Square — 1540 Broadway', lat: 40.7576, lng: -73.9858, operator: 'Times Square Live' },
  { id: 'ts-1515', videoId: 'X4P3JK-pIxo', name: 'Times Square — 1515 Broadway', lat: 40.7566, lng: -73.9866, operator: 'Times Square Live' },
  { id: 'ts-surveillancemap', videoId: 'mkX71WMAmNI', name: 'Times Square — street level', lat: 40.7586, lng: -73.9851, operator: 'SurveillanceMap' },

  // ── Midtown / observation decks ──
  { id: 'summit-vanderbilt', videoId: '2_PDaUJbfuI', name: 'SUMMIT One Vanderbilt — Midtown from above', lat: 40.7527, lng: -73.9785, operator: 'EarthCam' },
  { id: 'ues', videoId: 'R2jNOtYEwdI', name: 'Upper East Side — Manhattan', lat: 40.7736, lng: -73.9566, operator: 'NY Live Webcam' },
  { id: 'east-river-ferry', videoId: '9CNS-Ts_IzE', name: 'East River Ferry — East 34th St, Midtown', lat: 40.7434, lng: -73.9718, operator: 'NYC Webcam' },

  // ── Lower Manhattan / harbor ──
  { id: 'wtc', videoId: '5C9oM7C2Q9k', name: 'World Trade Center — Lower Manhattan', lat: 40.7127, lng: -74.0134, operator: 'EarthCam' },
  { id: 'above-the-sky', videoId: 'KuzVYn1Ucbg', name: 'Lower Manhattan — rooftop panorama', lat: 40.7098, lng: -74.0089, operator: 'SurveillanceMap' },
  { id: 'brooklyn-bridge', videoId: '1kvGNR_A3DY', name: 'Brooklyn Bridge, Lower Manhattan & New York Harbor', lat: 40.7061, lng: -73.9969, operator: 'NYC Live' },
  { id: 'harbor-streamtime', videoId: 'l7b5RFAkKhY', name: 'New York Harbor — Brooklyn waterfront', lat: 40.6912, lng: -74.0201, operator: 'StreamTime LIVE' },
  { id: 'harbor-4k', videoId: 'obqnslJKrxc', name: 'New York Harbor, Brooklyn & Manhattan skyline (4K)', lat: 40.6985, lng: -74.0248, operator: 'NYC Live Cam' },
  { id: 'statue-liberty', videoId: 'YHRYOL03ydw', name: 'Statue of Liberty — CrownCam', lat: 40.6892, lng: -74.0445, operator: 'EarthCam' },
  { id: 'little-italy', videoId: 'ATi3zih-tu8', name: 'Mulberry Street — Little Italy', lat: 40.7191, lng: -73.9973, operator: 'EarthCam' },

  // ── Outer boroughs ──
  { id: 'queens-skyline', videoId: 'nSVCEdMJ8kg', name: 'Queens — Manhattan skyline view', lat: 40.7498, lng: -73.9402, operator: 'NYC Webcam' },
  { id: 'coney-island', videoId: 'H67j7H-7QD0', name: 'Coney Island — boardwalk & beach', lat: 40.5755, lng: -73.9707, operator: 'EarthCam' },
  { id: 'lga', videoId: 'OUBslrCqREs', name: 'LaGuardia Airport — airfield (24/7)', lat: 40.7769, lng: -73.8740, operator: 'StreamTime LIVE' },

  // ── Hudson crossings — the corridor north out of the city ──
  { id: 'gwb-nyc', videoId: 'oYaMu6dHjkM', name: 'George Washington Bridge — NYC side', lat: 40.8517, lng: -73.9527, operator: 'GWB Live' },
  { id: 'gwb-hudson', videoId: '6eMnvWGsnmo', name: 'George Washington Bridge, Hudson River & West Side Highway', lat: 40.8490, lng: -73.9470, operator: 'Edgewater Live' },

  // ── NJ side, looking at the NYC skyline ──
  { id: 'sandy-hook', videoId: 'xIxvTSVeHGk', name: 'Sandy Hook Bay — NYC skyline (Highlands, NJ)', lat: 40.3970, lng: -73.9860, operator: 'Highlands Harbor Cam' },
];

/** Curated constant; async only to match the fetcher signature. */
export async function fetchNycWebcams(): Promise<CctvCamera[]> {
  return CAMS.map((c) => ({
    id: `nyc-webcam-${c.id}`,
    lat: c.lat,
    lng: c.lng,
    name: c.name,
    city: 'New York City',
    country: 'US',
    // nocookie + muted: browsers block audible autoplay, so a muted start is
    // what makes the tile actually begin playing.
    stream_url: `https://www.youtube-nocookie.com/embed/${c.videoId}?autoplay=1&mute=1`,
    stream_type: 'iframe',
    external_url: `https://www.youtube.com/watch?v=${c.videoId}`,
    source: `Live Webcam / ${c.operator}`,
  }));
}
