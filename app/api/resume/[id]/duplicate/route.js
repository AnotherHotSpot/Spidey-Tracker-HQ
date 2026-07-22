import { getFullResume, duplicateResume } from '@/backend/lib/resume';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const r = duplicateResume(Number(id), (await body(req))?.label);
  if (r.error) return json(r, { status: 400 });
  return json(getFullResume(r.id), { status: 201 });
}
