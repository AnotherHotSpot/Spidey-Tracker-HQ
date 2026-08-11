import { db } from '@/backend/db';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Rename, or archive/restore. Without this the only way to fix a habit's name
// was to delete it — which cascades habit_logs and destroys the whole streak
// history for a typo.
export async function PATCH(req, { params }) {
  const { id } = await params;
  const cur = db.prepare('SELECT * FROM habits WHERE id = ?').get(id);
  if (!cur) return err('not found', 404);
  const input = await body(req);
  const sets = [];
  const args = [];
  if ('name' in input) {
    if (!String(input.name || '').trim()) return err('name cannot be empty');
    sets.push('name = ?');
    args.push(String(input.name).trim());
  }
  if ('active' in input) {
    sets.push('active = ?');
    args.push(Number(input.active) ? 1 : 0);
  }
  if (sets.length) {
    db.prepare(`UPDATE habits SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  }
  return json(db.prepare('SELECT * FROM habits WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  // Detach before deleting. goals.habit_id was added by ALTER TABLE and SQLite
  // cannot retrofit a foreign key, so nothing reclaims it for us — an orphaned
  // habit_id leaves a goal filtering on entity_ids that can never match again:
  // a bar frozen at zero with no visible cause. Falling back to a manual filter
  // keeps the goal usable by hand.
  db.prepare(
    `UPDATE goals SET habit_id = NULL, source_filter = '{"sources":["manual"]}' WHERE habit_id = ?`
  ).run(id);
  db.prepare('DELETE FROM habits WHERE id = ?').run(id);
  return noContent();
}
