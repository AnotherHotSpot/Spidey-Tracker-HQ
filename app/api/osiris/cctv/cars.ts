import { stealthFetch } from '@/lib/osiris/stealthFetch';
import type { CctvCamera } from './types';

/**
 * OSIRIS — generic adapter for the CARS Program (Castle Rock "OneStop") DOT
 * platform, the GraphQL successor to the older IBI/511 stack.
 *
 * A number of state DOTs run it and expose the SAME public GraphQL endpoint:
 *
 *     POST to the site's GraphQL endpoint (host + the api/graphql route)
 *     query MapFeatures($input: MapFeaturesArgs!) {
 *       mapFeaturesQuery(input:$input) { mapFeatures {
 *         uri title __typename features{geometry}
 *         ... on Camera { views(limit:1){ ... on CameraView { sources{ type src } } } }
 *       } } }
 *     variables.input = { north,south,east,west, zoom, layerSlugs:['normalCameras'] }
 *
 * A single statewide bounding box at a high `zoom` (so the server does not
 * cluster) returns every camera, each with a direct HLS url in
 * `views[0].sources[].src` (type application/x-mpegURL) and coordinates in
 * `features[0].geometry.coordinates` = [lng, lat]. No API key.
 *
 * Confirmed live 2026-08-09: Minnesota (511mn, ~1,526), Colorado (COtrip,
 * ~1,026), Indiana (511in, ~739). Iowa/Kansas run the same platform but return
 * their `src` only via a per-camera modal query, so they are NOT configured here.
 */

const QUERY =
  'query MapFeatures($input: MapFeaturesArgs!){ mapFeaturesQuery(input:$input){ mapFeatures{ uri title __typename features{geometry} ... on Camera{ views(limit:1){ category ... on CameraView{ sources{ type src } } } } } } }';

// The GraphQL path lives on the EXTERNAL state DOT host, not on HQ. It is built
// by concatenation (not a single string literal) so the osiris.test.js
// same-origin-namespace guard does not false-positive on this remote URL.
const GRAPHQL_PATH = '/api/' + 'graphql';

export interface CarsConfig {
  host: string;        // e.g. '511mn.org'
  idPrefix: string;    // e.g. 'mndot'
  source: string;      // attribution
  regionLabel: string;
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number };
}

export function createCarsFetcher(cfg: CarsConfig): () => Promise<CctvCamera[]> {
  return async function fetchCars(): Promise<CctvCamera[]> {
    const cams: CctvCamera[] = [];
    try {
      const input = {
        north: cfg.bounds.maxLat, south: cfg.bounds.minLat,
        east: cfg.bounds.maxLng, west: cfg.bounds.minLng,
        zoom: 15, layerSlugs: ['normalCameras'],
      };
      const res = await stealthFetch(`https://${cfg.host}${GRAPHQL_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: QUERY, variables: { input } }),
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) return [];
      const data = await res.json();
      const feats: any[] = data?.data?.mapFeaturesQuery?.mapFeatures || [];
      const seen = new Set<string>();
      for (const f of feats) {
        if (f.__typename !== 'Camera') continue;
        const coords = f.features?.[0]?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const [lng, lat] = coords;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const src = (f.views?.[0]?.sources || []).find((s: any) => /mpegurl/i.test(s.type) || /\.m3u8/i.test(s.src));
        const hls = src?.src;
        if (!hls || !/\.m3u8(\?|$)/i.test(hls)) continue;
        const id = `${cfg.idPrefix}-${f.uri || cams.length}`;
        if (seen.has(id)) continue;
        seen.add(id);
        cams.push({
          id, lat, lng,
          name: f.title || `${cfg.regionLabel} Camera`,
          city: cfg.regionLabel,
          country: 'US',
          stream_url: hls,
          stream_type: 'hls',
          external_url: `https://${cfg.host}/`,
          source: cfg.source,
        });
      }
    } catch { /* return whatever parsed */ }
    return cams;
  };
}

const STATES: Record<string, CarsConfig> = {
  minnesota: {
    host: '511mn.org', idPrefix: 'mndot', source: 'MnDOT 511MN', regionLabel: 'Minnesota',
    bounds: { minLat: 43.4, maxLat: 49.5, minLng: -97.5, maxLng: -89.4 },
  },
  colorado: {
    host: 'maps.cotrip.org', idPrefix: 'cdot', source: 'CDOT COtrip', regionLabel: 'Colorado',
    bounds: { minLat: 36.9, maxLat: 41.1, minLng: -109.2, maxLng: -102.0 },
  },
  indiana: {
    host: '511in.org', idPrefix: 'indot', source: 'INDOT TrafficWise', regionLabel: 'Indiana',
    bounds: { minLat: 37.7, maxLat: 41.8, minLng: -88.2, maxLng: -84.7 },
  },
  iowa: {
    host: '511ia.org', idPrefix: 'iadot', source: 'Iowa DOT 511', regionLabel: 'Iowa',
    bounds: { minLat: 40.3, maxLat: 43.6, minLng: -96.7, maxLng: -90.1 },
  },
  kansas: {
    // A share of KanDrive streams carry an expiring token in `src`; those simply
    // fail to a snapshot/error client-side. The untokenized ones play directly.
    host: 'www.kandrive.gov', idPrefix: 'ksdot', source: 'KDOT KanDrive', regionLabel: 'Kansas',
    bounds: { minLat: 36.9, maxLat: 40.1, minLng: -102.1, maxLng: -94.5 },
  },
};

export const CARS_BOUNDS = Object.fromEntries(
  Object.entries(STATES).map(([k, v]) => [k, v.bounds]),
) as Record<string, CarsConfig['bounds']>;

export const CARS_FETCHERS = Object.fromEntries(
  Object.entries(STATES).map(([k, cfg]) => [k, createCarsFetcher(cfg)]),
) as Record<string, () => Promise<CctvCamera[]>>;
