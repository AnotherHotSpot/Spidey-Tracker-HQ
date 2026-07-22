import { db } from '@/backend/db';
import { getFullResume, updateEntry, touch } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const resumeIdOf = (eid) =>
  db
    .prepare('SELECT s.resume_id FROM resume_entries e JOIN resume_sections s ON s.id = e.section_id WHERE e.id = ?')
    .get(eid);

export async function PUT(req, { params }) {
  const { eid: raw } = await params;
  const eid = Number(raw);
  const r = updateEntry(eid, await body(req));
  if (r.error) return json(r, { status: 400 });
  return json(getFullResume(resumeIdOf(eid).resume_id));
}

export async function DELETE(req, { params }) {
  const { eid: raw } = await params;
  const eid = Number(raw);
  const row = resumeIdOf(eid);
  if (!row) return err('unknown entry', 404);
  db.prepare('DELETE FROM resume_entries WHERE id = ?').run(eid);
  touch(row.resume_id);
  return json(getFullResume(row.resume_id));
}
