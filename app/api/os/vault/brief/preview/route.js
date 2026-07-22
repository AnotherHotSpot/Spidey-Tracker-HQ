import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Daily brief: preview shows the exact content + diff; write commits it.
export async function POST(req) {
  try {
    const { previewBrief } = await import('@/backend/os/vault/brief.js');
    return jsonControlPlane(await previewBrief((await body(req))?.date || undefined));
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 400 });
  }
}
