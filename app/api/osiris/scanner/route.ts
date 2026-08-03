/**
 * ═══════════════════════════════════════════════════════════════
 *  OSIRIS — RECON Scanner
 *  GET /api/osiris/scanner?target=<host>&type=<type>
 *
 *  Upstream this route was a PROXY: it validated the target and forwarded to a
 *  service at $SCANNER_URL, returning 503 "Scanner not configured" when that
 *  env var was unset. That service is not part of the osiris repo, so six of
 *  the RECON tools were dead on a fresh clone.
 *
 *  HQ implements the scanner itself — backend/osiris/scan.js, pure Node, no
 *  nmap and no Docker — so this route calls it directly, and the proxy hop, the
 *  shared secret and the 503 are all gone.
 *
 *  The safety posture is upstream's, deliberately unchanged:
 *    • every target goes through the SSRF guard before a socket opens. That
 *      check now lives INSIDE runScan rather than here, so a future second
 *      caller cannot skip it;
 *    • per-IP rate limiting stays;
 *    • the scan-type allowlist stays closed — `deep` (65k ports), `ports`,
 *      `banner` and `traceroute` remain unavailable and return 403.
 * ═══════════════════════════════════════════════════════════════
 */

import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/osiris/ssrf-guard';
import { runScan, SCAN_TYPES } from '@/backend/osiris/scan.js';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const clientIp = getClientIp(req);
  // Scans open real sockets against third parties; the limiter is what stops a
  // stuck UI loop from becoming something the target reads as an attack.
  if (isRateLimited(clientIp, 10, 60_000)) {
    return NextResponse.json(
      {
        error: 'Rate limit exceeded',
        detail: 'Maximum 10 scans per minute. Please wait before scanning again.',
      },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }

  const { searchParams } = new URL(req.url);
  const target = searchParams.get('target')?.trim();
  const scanType = (searchParams.get('type') || 'quick').trim();

  if (!target) {
    return NextResponse.json({ error: 'Missing target parameter' }, { status: 400 });
  }

  try {
    const result = await runScan(scanType, target);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    const err = e as Error & { status?: number };
    // A refused target is a deliberate, explainable outcome — surface the
    // guard's reason so a blocked private-range scan does not read as a bug.
    return NextResponse.json(
      {
        error: err.message || 'Scan failed',
        target,
        scan_type: scanType,
        allowed_types: [...SCAN_TYPES],
      },
      { status: err.status ?? 500 },
    );
  }
}
