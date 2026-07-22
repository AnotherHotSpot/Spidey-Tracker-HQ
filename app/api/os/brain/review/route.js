import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const review = await import('@/backend/os/brain/review.js');
  return jsonControlPlane({ pending: review.pendingDiffs(), violations: review.violations() });
}
