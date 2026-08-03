/**
 * ═══════════════════════════════════════════════════════════════
 *  OSIRIS — Entity Resolution
 *  GET /api/osiris/intel/resolve?type=<type>&id=<id>
 *
 *  Replaces upstream's separate `osiris-intel` Express service (port 4000,
 *  its own Dockerfile). The logic moved verbatim into
 *  backend/osiris/intel-core.js and is called in-process here — one less
 *  process, one less port, and no Docker requirement on this machine.
 *
 *  Consumed by app/api/osiris/entity/expand and the console's entity graph.
 * ═══════════════════════════════════════════════════════════════
 */

import { NextResponse } from 'next/server';
import {
  RESOLVERS,
  ALLOWED_TYPES,
  isRateLimited,
  sanitizeId,
  ensureSanctions,
  intelStatus,
} from '@/backend/osiris/intel-core.js';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);

  // HQ binds loopback, so every caller is this machine; the limiter is really a
  // runaway-client guard rather than a multi-tenant control. Kept regardless —
  // /resolve fans out to Wikidata, and hammering someone else's SPARQL endpoint
  // is how you get blocked.
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  if (isRateLimited(ip)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  const type = (url.searchParams.get('type') || '').toLowerCase().trim();
  const rawId = (url.searchParams.get('id') || '').trim();

  if (!type || !ALLOWED_TYPES.has(type)) {
    return NextResponse.json(
      { error: `Invalid type. Allowed: ${[...ALLOWED_TYPES].join(', ')}` },
      { status: 400 },
    );
  }
  if (!rawId || rawId.length < 2 || rawId.length > 200) {
    return NextResponse.json({ error: 'Invalid id (2-200 chars)' }, { status: 400 });
  }

  const id = sanitizeId(rawId);
  if (id.length < 2) {
    return NextResponse.json({ error: 'ID contains too many invalid characters' }, { status: 400 });
  }

  try {
    // Deferred, not eager: this is the first point at which the user has asked
    // for something that needs the sanctions index, so this is where it may be
    // downloaded. See ensureSanctions().
    await ensureSanctions();

    const props: Record<string, string> = {};
    for (const key of ['registration', 'model', 'icao24'] as const) {
      const v = url.searchParams.get(key);
      if (v) props[key] = sanitizeId(v);
    }

    const result = await RESOLVERS[type](id, props);
    const status = intelStatus();

    return NextResponse.json(
      {
        nodes: result.nodes,
        links: result.links,
        entity: { type, id },
        source: 'OSIRIS Intelligence Layer',
        sanctions_index_size: status.sanctions_entries,
        wikidata_cache_hits: status.wikidata_cache_size,
        timestamp: new Date().toISOString(),
      },
      { headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200' } },
    );
  } catch (e) {
    console.error('[INTEL] Resolve error:', e);
    return NextResponse.json(
      { error: 'Resolution failed', nodes: [], links: [] },
      { status: 500 },
    );
  }
}
