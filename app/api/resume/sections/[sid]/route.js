import { db } from '@/backend/db';
import { getFullResume, touch } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PUT(req, { params }) {
  const { sid: raw } = await params;
  const sid = Number(raw);
  const cur = db.prepare('SELECT * FROM resume_sections WHERE id = ?').get(sid);
  if (!cur) return err('unknown section', 404);
  const input = await body(req);
  db.prepare('UPDATE resume_sections SET title = ?, body = ? WHERE id = ?')
    .run(input?.title ?? cur.title, input?.body ?? cur.body, sid);
  touch(cur.resume_id);
  return json(getFullResume(cur.resume_id));
}

export async function DELETE(req, { params }) {
  const { sid: raw } = await params;
  const sid = Number(raw);
  const cur = db.prepare('SELECT * FROM resume_sections WHERE id = ?').get(sid);
  if (!cur) return err('unknown section', 404);
  db.prepare('DELETE FROM resume_sections WHERE id = ?').run(sid);
  touch(cur.resume_id);
  return json(getFullResume(cur.resume_id));
}
