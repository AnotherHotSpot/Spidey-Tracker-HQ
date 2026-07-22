import { db } from '@/backend/db';
import { generateForClass, deleteClassOccurrences } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body, noContent } from '@/lib/http';
import { normalize } from '../_normalize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  if (!c) return err('not found', 404);
  return json(c);
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  if (!existing) return err('not found', 404);
  const c = normalize(await body(req));
  const cols = Object.keys(c);
  if (cols.length) {
    db.prepare(`UPDATE classes SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((k) => c[k]), id
    );
  }
  generateForClass(id);
  return json(db.prepare('SELECT * FROM classes WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  deleteClassOccurrences(id);
  db.prepare('DELETE FROM classes WHERE id = ?').run(id);
  if (existing) {
    emit({
      source: 'classes', kind: 'class.deleted',
      ref: { type: 'class', id: existing.id },
      payload: { name: existing.name },
    });
  }
  return noContent();
}
