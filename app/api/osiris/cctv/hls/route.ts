import { NextRequest, NextResponse } from 'next/server';
import { safeFetch, isRateLimited, getClientIp } from '@/lib/osiris/ssrf-guard';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * OSIRIS — HLS stream proxy.
 *
 * hls.js loads an .m3u8 and its .ts/.m4s segments with the browser's own fetch,
 * so a public traffic-cam stream only plays if its CDN sends CORS headers AND is
 * same-scheme as the page. A large share of agency streams satisfy neither: they
 * omit `Access-Control-Allow-Origin`, gate on Referer/User-Agent, or are http on
 * an https page. Those all fail in the browser but succeed server-side, so this
 * route fetches the manifest and every segment with browser-like headers and
 * re-serves them same-origin with `Access-Control-Allow-Origin: *`.
 *
 * The manifest is rewritten so that every child-playlist / segment / key / map
 * URI points back through this proxy — otherwise the browser would go straight
 * to the CORS-less origin for the segments and stall after the manifest.
 *
 * The client (CameraViewer) tries a stream DIRECTLY first and only falls back to
 * this proxy on a fatal network error, so streams that already send CORS (e.g.
 * the skyvdn.com DOT CDN) never touch it.
 *
 * Abuse control, in order: per-IP rate limit → host allowlist (below) → the
 * shared SSRF guard (`safeFetch` blocks loopback/RFC1918/link-local/metadata and
 * re-validates every redirect hop). The allowlist is the important one: without
 * it this is an open proxy. Add a host suffix here when you add a camera source
 * whose stream needs proxying; a source that plays directly does NOT need one.
 */
const ALLOWED_HOST_SUFFIXES = [
  // US DOT HLS CDN (already CORS-clean — allowed so the proxy fallback still
  // works if a given edge node drops the header).
  'skyvdn.com',
  'nysdot.skyvdn.com',
  // MDOT SHA CHART (Maryland) — its strmr* hosts are frequently unreachable;
  // proxying at least lets the attempt fail fast server-side before we degrade.
  'sha.maryland.gov',
  'chart.maryland.gov',
  'maryland.gov',
  // Public webcam networks that publish live HLS but no CORS header.
  'skylinewebcams.com',
  'cdn-cf.skylinewebcams.com',
  'ipcamlive.com',
  'wtv.wsdot.wa.gov',
  'wsdot.wa.gov',
  'its.txdot.gov',
  'houstontranstar.org',
  'ohgo.com',
  'itsgeorgia.org',
  'video.dot.ca.gov',
  'cwwp2.dot.ca.gov',
  'wzmedia.dot.ca.gov',
  'vdotcameras.com',
  'deldot.gov',
  'modot.mo.gov',
  'video.dot.state.mn.us',
  'cotrip.org',
  'trafficwise.org',
  'wowza.com',
  'nmroads.com',
  'algotraffic.com',
  'iowadot.gov',
  'njta.gov',
  'roadsummary.com',
  'idrivearkansas.com',
  'worldssl.net',
  'giize.com',
  'earthcam.com',
  'streams.earthcam.com',
];

function hostAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some((s) => h === s || h.endsWith('.' + s));
}

// A few sources hotlink-gate on a Referer that is NOT their own stream host —
// e.g. iDriveArkansas's `actis.` feed and its worldssl CDN both 403 unless the
// Referer is the public site `idrivearkansas.com`. Default is the target's own
// origin (satisfies the common self-referer check).
function refererFor(hostname: string): string {
  const h = hostname.toLowerCase();
  if (h.endsWith('idrivearkansas.com') || h.endsWith('worldssl.net')) return 'https://idrivearkansas.com/';
  return `https://${hostname}/`;
}

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
};

const PROXY_BASE = '/api/osiris/cctv/hls?url=';

/** True if this looks like an HLS playlist rather than a binary segment. */
function looksLikePlaylist(pathname: string, contentType: string, head: string): boolean {
  if (/\.m3u8($|\?)/i.test(pathname)) return true;
  if (/mpegurl/i.test(contentType)) return true;
  return head.startsWith('#EXTM3U');
}

/**
 * Rewrite every URI in a manifest to route back through this proxy, resolved to
 * an absolute upstream URL against the manifest's own location.
 */
function rewritePlaylist(body: string, baseUrl: string): string {
  const abs = (uri: string): string => {
    try {
      return `${PROXY_BASE}${encodeURIComponent(new URL(uri, baseUrl).toString())}`;
    } catch {
      return uri;
    }
  };
  return body
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (t === '') return line;
      if (t.startsWith('#')) {
        // Attribute URIs: EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF,
        // EXT-X-PART, EXT-X-PRELOAD-HINT all carry URI="...".
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${abs(uri)}"`);
      }
      // A bare URI line: a child playlist (after #EXT-X-STREAM-INF) or a segment.
      return abs(t);
    })
    .join('\n');
}

export async function GET(request: NextRequest) {
  const ip = getClientIp(request);
  if (isRateLimited(ip, 240, 60_000)) {
    return NextResponse.json({ error: 'rate limited' }, { status: 429 });
  }

  const url = request.nextUrl.searchParams.get('url');
  if (!url) return NextResponse.json({ error: 'Missing url parameter' }, { status: 400 });

  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return NextResponse.json({ error: 'Invalid URL' }, { status: 400 });
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return NextResponse.json({ error: 'Bad protocol' }, { status: 400 });
  }
  if (!hostAllowed(target.hostname)) {
    return NextResponse.json({ error: 'Forbidden host: ' + target.hostname }, { status: 403 });
  }

  try {
    // safeFetch re-validates the host (and every redirect hop) against the SSRF
    // guard before the socket opens. Referer/Origin are set to the stream's own
    // origin to satisfy hotlink checks.
    const res = await safeFetch(target.toString(), {
      headers: {
        ...BROWSER_HEADERS,
        // Referer satisfies hotlink checks. We deliberately do NOT send Origin:
        // it is a browser-CORS header that some CDNs (e.g. iDriveArkansas's
        // worldssl edge) treat as a cross-origin request and 403.
        Referer: refererFor(target.hostname),
      },
      signal: AbortSignal.timeout(9000),
      // `maxRedirects` is a real, load-bearing option: ssrf-guard reads it off
      // `init`, deletes it before calling fetch(), and uses it to bound the
      // manual redirect loop that re-validates every hop.
      //
      // It needs NO `@ts-expect-error`. safeFetch is untyped JS, so its `init`
      // is not a strict `RequestInit` and TS never objects to the extra key —
      // which makes a directive here *itself* the error ("Unused '@ts-expect-error'
      // directive") and fails the build's type-check step. Don't add one back.
      maxRedirects: 3,
    });

    if (res.status >= 400) {
      return NextResponse.json({ error: `Upstream ${res.status}` }, { status: 502 });
    }

    const contentType = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    const head = buf.subarray(0, 8).toString('utf8');

    if (looksLikePlaylist(target.pathname, contentType, head)) {
      // Rewrite child URIs against the FINAL url after any redirects (res.url),
      // not the originally-requested one — sources like iDriveArkansas 302 from a
      // stable feed url to a token'd CDN playlist whose relative chunklist/segment
      // paths must resolve against the CDN host, not the feed host.
      const base = res.url || target.toString();
      const rewritten = rewritePlaylist(buf.toString('utf8'), base);
      return new NextResponse(rewritten, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    // Binary segment / key / init — pass the bytes straight through.
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': contentType || 'video/mp2t',
        'Cache-Control': 'public, max-age=2, stale-while-revalidate=4',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error: any) {
    const msg = error?.name === 'TimeoutError' ? 'timeout' : error?.message || 'unknown';
    return NextResponse.json({ error: 'HLS proxy failed: ' + msg }, { status: 502 });
  }
}
