import { db } from '@/backend/db';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Bulk-save graph node positions (from the editable connections grid).
export async function POST(req) {
  const input = await body(req);
  const positions = Array.isArray(input?.positions) ? input.positions : [];
  const upd = db.prepare('UPDATE people SET pos_x = ?, pos_y = ? WHERE id = ?');
  // node:sqlite has no .transaction() — BEGIN/COMMIT/ROLLBACK by hand.
  db.exec('BEGIN');
  try {
    for (const p of positions) upd.run(p.x, p.y, p.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return json({ error: e.message }, { status: 500 });
  }
  return json({ ok: true, saved: positions.length });
}
