import { jsonControlPlane, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { q: term, k } = q(req);
  const query = (term || '').toString().trim();
  if (!query) return jsonControlPlane({ error: 'q required' }, { status: 400 });
  const { searchWithNeighborhood } = await import('@/backend/os/vault/search.js');
  return jsonControlPlane({ query, results: await searchWithNeighborhood(query, Number(k) || 5) });
}
