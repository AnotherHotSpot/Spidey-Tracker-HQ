import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';
import { normalize, withPerson, SELECT } from '../_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM map_items WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const m = normalize(await body(req));
  delete m.kind; // kind is immutable
  const cols = Object.keys(m);
  if (cols.length) {
    db.prepare(`UPDATE map_items SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((k) => m[k]), id
    );
  }
  return json(withPerson(db.prepare(`${SELECT} WHERE m.id = ?`).get(id)));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  db.prepare('DELETE FROM map_items WHERE id = ?').run(id);
  return noContent();
}
