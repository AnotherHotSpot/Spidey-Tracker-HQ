import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Falsifiability: user agrees/disagrees with an applied pattern.
export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  if (typeof input?.agree !== 'boolean') {
    return jsonControlPlane({ error: 'agree: boolean required' }, { status: 400 });
  }
  const review = await import('@/backend/os/brain/review.js');
  return jsonControlPlane(await review.judgePattern(Number(id), input.agree));
}
