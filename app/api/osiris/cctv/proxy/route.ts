import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

/**
 * CCTV picture proxy: one webcam CDN shows its pictures only to its own pages,
 * so HQ's server fetches them for the map.
 *
 * The address arrives in the request, so whoever can send HQ a request picks
 * it. Until v1.6.1 this route pasted that address into a shell command line
 * (CWE-78) and handed back whatever page came out: a link on any web site could
 * run a program on this PC, and a framed camera page could act as HQ. So: one
 * site, https, no redirects, no shell, and nothing but a picture comes back.
 * Another camera source that needs this gets its own line here, never a
 * looser rule. web-boundary.test.js keeps shells out of every route.
 */
const ORIGIN = 'https://cdn.skylinewebcams.com';

export async function GET(request: NextRequest) {
  let target: URL;
  try {
    target = new URL(request.nextUrl.searchParams.get('url') || '');
  } catch {
    return NextResponse.json({ error: 'Missing or invalid url' }, { status: 400 });
  }
  if (target.origin !== ORIGIN) {
    return NextResponse.json({ error: 'Forbidden domain' }, { status: 403 });
  }

  try {
    const res = await fetch(target, {
      headers: {
        Accept: 'image/*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Referer: `${ORIGIN}/`,
      },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)\b/i.test(type)) {
      return NextResponse.json({ error: `Upstream ${res.status}` }, { status: 502 });
    }
    return new NextResponse(res.body, {
      headers: {
        'Content-Type': type,
        'Cache-Control': 'public, max-age=5, stale-while-revalidate=10',
      },
    });
  } catch (error: any) {
    return NextResponse.json({ error: `Proxy failed: ${error?.name || 'unknown'}` }, { status: 502 });
  }
}
