import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Run distillation on demand.
export async function POST() {
  const { distill } = await import('@/backend/os/brain/distill.js');
  try {
    return jsonControlPlane(await distill({ trigger: 'manual' }));
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 500 });
  }
}
