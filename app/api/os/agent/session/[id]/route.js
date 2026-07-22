import { sessionInfo } from '@/backend/os/agent/kernel';
import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const info = sessionInfo(id);
  if (!info) return jsonControlPlane({ error: 'unknown session' }, { status: 404 });
  return jsonControlPlane(info);
}
