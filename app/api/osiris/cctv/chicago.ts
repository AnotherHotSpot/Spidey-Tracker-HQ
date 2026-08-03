import type { CctvCamera } from './types';

/**
 * OSIRIS — Chicago / Gateway Travel Information System cameras.
 * Source: travelmidwest.com (LMIGA — the Lake Michigan Interstate Gateway
 * Alliance), the shared traveler system for the Chicago region. NO API KEY.
 *
 * ~1,565 cameras across 61 expressways, ~530 of them inside the Chicago metro:
 * the Dan Ryan, Kennedy, Edens, Eisenhower, Stevenson, Bishop Ford, Kingery,
 * Tri-State, Jane Addams, Reagan Memorial and the Elgin O'Hare, plus the
 * numbered interstates. Contributing agencies: Illinois Tollway, IDOT, InDOT,
 * WisDOT, IowaDOT, KYTC and Lake County.
 *
 * Finding this took reading the site's React bundle: travelmidwest.com is a SPA
 * whose URLs give nothing away, and the endpoint only answers a GET with a
 * `path` query (POST returns an empty report, and /lmiga/tripRouteCameras.json
 * — the obvious-looking one — is a 405).
 *
 * IMPORTANT — these are refreshing JPEG SNAPSHOTS, not video streams. The feed
 * reports each image's age (typically 2-5 minutes) and there is no HLS on offer
 * from these agencies. `stream_type` is therefore 'jpg' and the viewer re-polls
 * the image. For true live VIDEO in the US, use the HLS states: NY, MD, SC, GA,
 * FL, PA, NC, NV, WI, LA.
 */

const BASE = 'https://www.travelmidwest.com/lmiga';
// 'GATEWAY' is the root of the region tree returned by cameraReportLocations.json.
const DATA_URL = `${BASE}/cameraReport.json?path=GATEWAY`;

// Chicago metro plus the Gateway corridor (northern IL, NW Indiana, southern
// Wisconsin). Deliberately wider than the city so the expressway network is
// continuous rather than clipped at the county line.
const GATEWAY_BOUNDS = { minLat: 38.0, maxLat: 43.6, minLng: -91.5, maxLng: -84.8 };

interface GatewayImage { age?: string | null; url?: string | null }

interface GatewayCell {
  externalId?: string | null;
  name?: string | null;
  agency?: string | null;
  location?: string | null;
  imageAge?: string | null;
  imageDirections?: Record<string, GatewayImage> | null;
  direction?: string | null;
  url?: string | null;
  latitude?: number;
  longitude?: number;
}

interface GatewayTable { displayName?: string | null; cells?: GatewayCell[] | null }

/** The feed HTML-escapes agency names ("Illinois&nbsp;Tollway"). */
const clean = (s?: string | null): string =>
  (s || '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();

export function mapGatewayCell(cell: GatewayCell, road: string): CctvCamera | null {
  const lat = cell?.latitude;
  const lng = cell?.longitude;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (
    (lat as number) < GATEWAY_BOUNDS.minLat || (lat as number) > GATEWAY_BOUNDS.maxLat ||
    (lng as number) < GATEWAY_BOUNDS.minLng || (lng as number) > GATEWAY_BOUNDS.maxLng
  ) {
    return null;
  }

  // Two shapes in the same feed: most cells carry a single `url`; ~320 carry an
  // `imageDirections` map keyed by compass direction. Prefer the direction the
  // cell nominates, else whichever comes first.
  let image = cell.url || null;
  let dirLabel = '';
  if (!image && cell.imageDirections) {
    const dirs = cell.imageDirections;
    const key = (cell.direction && dirs[cell.direction]) ? cell.direction : Object.keys(dirs)[0];
    if (key && dirs[key]?.url) {
      image = dirs[key].url as string;
      dirLabel = ` ${key}B`;
    }
  }
  if (!image) return null;

  const id = clean(cell.externalId) || clean(cell.name);
  if (!id) return null;

  const where = clean(cell.location) || road || 'Chicago Area Camera';
  const agency = clean(cell.agency) || 'Gateway';

  return {
    // externalId is URL-encoded on Tollway rows and can contain %2F etc.
    id: `gateway-${encodeURIComponent(id).slice(0, 80)}`,
    lat: lat as number,
    lng: lng as number,
    name: road && !where.includes(road) ? `${road} — ${where}${dirLabel}` : `${where}${dirLabel}`,
    city: 'Chicago Area',
    country: 'US',
    feed_url: image,
    // Snapshots only — see the note at the top of this file.
    stream_type: 'jpg',
    external_url: 'https://www.travelmidwest.com/',
    source: `Gateway / ${agency}`,
  };
}

export async function fetchChicagoCameras(): Promise<CctvCamera[]> {
  try {
    // Plain fetch, NOT stealthFetch, deliberately.
    //
    // stealthFetch injects forged X-Forwarded-For / X-Real-IP headers on every
    // request. travelmidwest.com does not tolerate them: with those headers the
    // request hangs until the abort timeout and the layer silently comes back
    // empty. Without them it answers in ~0.4s. A plain, honest User-Agent is
    // also the right thing to send at a public agency endpoint.
    const res = await fetch(DATA_URL, {
      signal: AbortSignal.timeout(25000),
      // `cache: 'no-store'` is required, not a preference. Next patches the
      // global fetch to cache responses, and this one is ~720KB of JSON — inside
      // a route handler the cached path hangs until the abort fires and the
      // layer comes back empty, while the identical request outside Next
      // completes in ~0.4s. It is live traffic imagery; caching it is wrong
      // anyway.
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Referer: 'https://www.travelmidwest.com/',
        'User-Agent': 'OSIRIS/1.0 (traffic camera aggregator)',
      },
    });
    if (!res.ok) return [];

    const body = await res.json();
    const tables: GatewayTable[] = Array.isArray(body?.reportTables) ? body.reportTables : [];

    const seen = new Map<string, CctvCamera>();
    for (const table of tables) {
      const road = clean(table.displayName);
      for (const cell of table.cells || []) {
        const cam = mapGatewayCell(cell, road);
        // The same physical camera is listed under every expressway it watches,
        // so dedupe on id rather than trusting the tables to be disjoint.
        if (cam) seen.set(cam.id, cam);
      }
    }
    return [...seen.values()];
  } catch {
    return [];
  }
}
