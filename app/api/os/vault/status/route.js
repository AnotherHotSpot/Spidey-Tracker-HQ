import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const { vaultStatus } = await import('@/backend/os/vault/index.js');
  return jsonControlPlane(vaultStatus());
}
