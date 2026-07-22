import { db } from '@/backend/db';
import { getFullResume, touch } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { sid: raw } = await params;
  const sid = Number(raw);
  const input = await body(req);
  const ids = Array.isArray(input?.ids) ? input.ids : null;
  if (!ids) return err('ids: array required');
  const sec = db.prepare('SELECT resume_id FROM resume_sections WHERE id = ?').get(sid);
  if (!sec) return err('unknown section', 404);
  const upd = db.prepare('UPDATE resume_entries SET sort_order = ? WHERE id = ? AND section_id = ?');
  ids.forEach((id, i) => upd.run(i, Number(id), sid));
  touch(sec.resume_id);
  return json(getFullResume(sec.resume_id));
}
