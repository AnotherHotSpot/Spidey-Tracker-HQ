import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/osiris/ssrf-guard';
import {
  RESOLVERS,
  ALLOWED_TYPES,
  sanitizeId,
  ensureSanctions,
  intelStatus,
} from '@/backend/osiris/intel-core.js';

export const dynamic = 'force-dynamic';

/**
 * Entity graph expansion.
 *
 * Upstream this was a thin HTTP proxy to the `osiris-intel` container, reached
 * over a fixed host and port that differed between Docker and dev. HQ folded
 * that service in-process — see backend/osiris/intel-core.js — so the network
 * hop is gone and the resolvers are called directly. Behaviour and response
 * shape are unchanged; what disappears is the 502 you used to get whenever the
 * sidecar was not running, which on this machine was always.
 *
 * /api/osiris/intel/resolve is the same logic exposed as its own endpoint.
 */

export async function GET(req: Request) {
  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp, 30, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const type = (searchParams.get('type') || '').toLowerCase().trim();
  const rawId = (searchParams.get('id') || '').trim();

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
    await ensureSanctions();

    const props: Record<string, string> = {};
    for (const key of ['registration', 'model', 'icao24'] as const) {
      const val = searchParams.get(key);
      if (val) props[key] = sanitizeId(val);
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
    console.error('[OSIRIS] Entity expand error:', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'Intelligence layer unavailable', nodes: [], links: [] },
      { status: 502 },
    );
  }
}
