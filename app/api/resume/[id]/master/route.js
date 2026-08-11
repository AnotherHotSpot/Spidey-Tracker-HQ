import { setMaster } from '@/backend/lib/resume';
import { json, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Promote a version to master (the one the agent defaults to).
export async function POST(req, { params }) {
  const { id } = await params;
  const r = setMaster(Number(id));
  if (r?.error) return err('unknown résumé', 404);
  return json(r);
}
