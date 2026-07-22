import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const store = await import('@/backend/os/brain/store.js');
  return jsonControlPlane({
    stats: store.brainStats(),
    facts: store.activeFacts(),
    patterns: store.activePatterns(),
    retired: store.retiredItems(),
  });
}
