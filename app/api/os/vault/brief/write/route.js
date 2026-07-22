import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  try {
    const { writeBrief } = await import('@/backend/os/vault/brief.js');
    return jsonControlPlane(await writeBrief((await body(req))?.date || undefined));
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 400 });
  }
}
