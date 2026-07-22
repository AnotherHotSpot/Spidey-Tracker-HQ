import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  const { rescan } = await import('@/backend/os/vault/index.js');
  return jsonControlPlane(await rescan());
}
