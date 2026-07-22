import { db } from '@/backend/db';
import { getFullResume, addEntry } from '@/backend/lib/resume';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { sid: raw } = await params;
  const sid = Number(raw);
  const r = addEntry(sid, await body(req));
  if (r.error) return json(r, { status: 400 });
  const sec = db.prepare('SELECT resume_id FROM resume_sections WHERE id = ?').get(sid);
  return json(getFullResume(sec.resume_id), { status: 201 });
}
