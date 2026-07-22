import { jsonControlPlane, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Today's brief content, built but NOT written (for the morning-brief card).
export async function GET(req) {
  try {
    const { buildBrief } = await import('@/backend/os/vault/brief.js');
    return jsonControlPlane(await buildBrief(q(req).date || undefined));
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 500 });
  }
}
