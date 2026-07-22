import { db } from '@/backend/db';
import { getFullResume, touch } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Full new order, so this also supports drag-and-drop later.
export async function POST(req, { params }) {
  const { id: raw } = await params;
  const resumeId = Number(raw);
  const input = await body(req);
  const ids = Array.isArray(input?.ids) ? input.ids : null;
  if (!ids) return err('ids: array required');
  const upd = db.prepare('UPDATE resume_sections SET sort_order = ? WHERE id = ? AND resume_id = ?');
  ids.forEach((id, i) => upd.run(i, Number(id), resumeId));
  touch(resumeId);
  return json(getFullResume(resumeId));
}
