import { db } from '@/backend/db';
import { getFullResume, touch } from '@/backend/lib/resume';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id: raw } = await params;
  const resumeId = Number(raw);
  if (!db.prepare('SELECT 1 FROM resumes WHERE id = ?').get(resumeId)) {
    return err('unknown résumé', 404);
  }
  const input = await body(req);
  const title = (input?.title || '').trim();
  if (!title) return err('title required');
  const next = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM resume_sections WHERE resume_id = ?')
    .get(resumeId).n;
  db.prepare('INSERT INTO resume_sections (resume_id, kind, title, body, sort_order) VALUES (?,?,?,?,?)')
    .run(resumeId, input?.kind === 'text' ? 'text' : 'entries', title, null, next);
  touch(resumeId);
  return json(getFullResume(resumeId), { status: 201 });
}
