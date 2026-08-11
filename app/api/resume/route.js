import { listResumes, getFullResume, createResume } from '@/backend/lib/resume';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(listResumes());
}

export async function POST(req) {
  const input = await body(req);
  // `data` lets a caller create a résumé pre-filled with a whole v5 document —
  // that's how import lands a parsed PDF without a second round trip.
  const r = createResume({ label: input?.label, isMaster: input?.is_master, data: input?.data });
  if (r.error) return json(r, { status: 400 });
  return json(getFullResume(r.id), { status: 201 });
}
