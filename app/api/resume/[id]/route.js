import { db } from '@/backend/db';
import { getFullResume, setContact } from '@/backend/lib/resume';
import { emit } from '@/backend/os/events';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const r = getFullResume(Number(id));
  if (!r) return err('unknown résumé', 404);
  return json(r);
}

export async function PUT(req, { params }) {
  const { id } = await params;
  const r = setContact(Number(id), await body(req));
  if (r?.error) return json(r, { status: 400 });
  return json(r);
}

export async function DELETE(req, { params }) {
  const { id: raw } = await params;
  const id = Number(raw);
  const row = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
  if (!row) return err('unknown résumé', 404);
  db.prepare('DELETE FROM resumes WHERE id = ?').run(id); // cascades to sections/entries
  emit({ source: 'resume', kind: 'resume.deleted', ref: { type: 'resume', id }, payload: { label: row.label } });
  return noContent();
}
