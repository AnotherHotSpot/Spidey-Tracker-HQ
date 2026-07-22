import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const review = await import('@/backend/os/brain/review.js');
  return jsonControlPlane(await review.approveDiff(Number(id), await body(req)));
}
