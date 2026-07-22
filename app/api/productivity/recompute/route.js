import { recomputeAll } from '@/backend/lib/productivity';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  const snapshots = recomputeAll();
  return json({ ok: true, snapshots });
}
