import { db } from '@/backend/db';
import { recordTaskDone, removeTaskDone } from '@/backend/lib/activity';
import {
  spawnNextOccurrence, unspawnNextOccurrence, normalize, validateTask, getTask, deleteTask,
} from '@/backend/lib/tasks';
import { json, err, body, noContent } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req, { params }) {
  const { id } = await params; // params is async in Next 16
  const cur = getTask(id);
  if (!cur) return err('not found', 404);

  const input = await body(req);
  const invalid = validateTask(input);
  if (invalid) return err(invalid);

  const t = normalize(input);
  if ('status' in t) {
    t.completed_at = t.status === 'done' ? new Date().toISOString() : null;
  }
  const cols = Object.keys(t);
  if (cols.length) {
    db.prepare(`UPDATE tasks SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((k) => t[k]), id
    );
  }
  const updated = getTask(id);
  if (cur.status !== 'done' && updated.status === 'done') {
    spawnNextOccurrence(updated);
    recordTaskDone(updated); // productivity auto-log (idempotent)
  } else if (cur.status === 'done' && updated.status !== 'done') {
    unspawnNextOccurrence(updated); // reopened — drop the follow-up it created
    removeTaskDone(updated.id); // reopened — score reflects current truth
  }
  return json(updated);
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  deleteTask(id);
  return noContent();
}
