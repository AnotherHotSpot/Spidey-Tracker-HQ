import { createIbi511Fetcher, type Ibi511Config } from './ibi511';

/**
 * OSIRIS — US state DOT cameras on the shared IBI/511 platform.
 *
 * Every entry here was confirmed live against
 * `https://{host}/List/GetData/Cameras` on 2026-08-01; the comment after each
 * is the camera count that host reported at the time. Together with Utah
 * (./utah.ts) and Maryland (./maryland.ts, a different vendor) this is the US
 * DOT coverage OSIRIS has.
 *
 * NOT here, because they run something else entirely and each needs its own
 * adapter: VA, IA, ND, MN, MT, NE, NJ, AL, VT, TN, SD, NM, KY, OH, MS, OK, MO,
 * CO, AR, KS, MI, RI, IL, DE, WV, SC, WY, MA, IN, TX, OR. California and
 * Washington are already covered separately in route.ts (Caltrans, WSDOT).
 *
 * Bounding boxes are deliberately generous — they exist to drop mis-geocoded
 * rows and cameras a neighbouring agency has published into the same feed, not
 * to clip the state precisely.
 */

const STATES: Record<string, Ibi511Config> = {
  florida: {
    host: 'fl511.com', idPrefix: 'fl511', source: 'FDOT FL511', regionLabel: 'Florida',
    bounds: { minLat: 24.3, maxLat: 31.2, minLng: -87.8, maxLng: -79.8 },
  }, // ~4,838
  georgia: {
    host: '511ga.org', idPrefix: 'gdot', source: 'GDOT 511GA', regionLabel: 'Georgia',
    bounds: { minLat: 30.2, maxLat: 35.2, minLng: -85.8, maxLng: -80.6 },
  }, // ~4,043
  pennsylvania: {
    host: '511pa.com', idPrefix: 'penndot', source: 'PennDOT 511PA', regionLabel: 'Pennsylvania',
    bounds: { minLat: 39.5, maxLat: 42.5, minLng: -80.7, maxLng: -74.5 },
  }, // ~1,510
  northcarolina: {
    host: 'drivenc.gov', idPrefix: 'ncdot', source: 'NCDOT DriveNC', regionLabel: 'North Carolina',
    bounds: { minLat: 33.6, maxLat: 36.8, minLng: -84.5, maxLng: -75.3 },
  }, // ~1,119
  nevada: {
    host: 'nvroads.com', idPrefix: 'nvdot', source: 'NDOT NVRoads', regionLabel: 'Nevada',
    bounds: { minLat: 34.8, maxLat: 42.2, minLng: -120.2, maxLng: -113.8 },
  }, // ~652
  arizona: {
    host: 'az511.gov', idPrefix: 'adot', source: 'ADOT AZ511', regionLabel: 'Arizona',
    bounds: { minLat: 31.1, maxLat: 37.2, minLng: -115.1, maxLng: -108.8 },
  }, // ~644
  wisconsin: {
    host: '511wi.gov', idPrefix: 'wisdot', source: 'WisDOT 511WI', regionLabel: 'Wisconsin',
    bounds: { minLat: 42.3, maxLat: 47.5, minLng: -93.0, maxLng: -86.6 },
  }, // ~488
  idaho: {
    host: '511.idaho.gov', idPrefix: 'itd', source: 'ITD Idaho 511', regionLabel: 'Idaho',
    bounds: { minLat: 41.8, maxLat: 49.2, minLng: -117.4, maxLng: -110.8 },
  }, // ~457
  newengland: {
    // One deployment shared by Maine, New Hampshire and Vermont — probing ME and
    // NH separately returns the same 404 records, so it is registered once.
    host: 'newengland511.org', idPrefix: 'ne511', source: 'New England 511', regionLabel: 'New England',
    bounds: { minLat: 42.5, maxLat: 47.6, minLng: -73.5, maxLng: -66.8 },
  }, // ~404
  connecticut: {
    host: 'ctroads.org', idPrefix: 'ctdot', source: 'CTDOT CTRoads', regionLabel: 'Connecticut',
    bounds: { minLat: 40.9, maxLat: 42.1, minLng: -73.8, maxLng: -71.7 },
  }, // ~347
  louisiana: {
    host: '511la.org', idPrefix: 'ladotd', source: 'LADOTD 511LA', regionLabel: 'Louisiana',
    bounds: { minLat: 28.8, maxLat: 33.1, minLng: -94.2, maxLng: -88.7 },
  }, // ~336
  alaska: {
    host: '511.alaska.gov', idPrefix: 'akdot', source: 'Alaska DOT&PF 511', regionLabel: 'Alaska',
    bounds: { minLat: 51.0, maxLat: 71.6, minLng: -180, maxLng: -129.0 },
  }, // ~125
};

/** Viewport hit-test boxes, keyed by the same region name. */
export const USA_511_BOUNDS = Object.fromEntries(
  Object.entries(STATES).map(([k, v]) => [k, v.bounds]),
) as Record<string, Ibi511Config['bounds']>;

/** Region name -> fetcher, ready to spread into REGION_FETCHERS. */
export const USA_511_FETCHERS = Object.fromEntries(
  Object.entries(STATES).map(([k, cfg]) => [k, createIbi511Fetcher(cfg)]),
) as Record<string, () => Promise<import('./types').CctvCamera[]>>;

export const USA_511_REGIONS = Object.keys(STATES);
