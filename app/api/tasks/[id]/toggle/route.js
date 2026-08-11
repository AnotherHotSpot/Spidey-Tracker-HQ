import { db } from '@/backend/db';
import { recordTaskDone, removeTaskDone } from '@/backend/lib/activity';
import { spawnNextOccurrence, unspawnNextOccurrence, getTask } from '@/backend/lib/tasks';
import { json, err } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const cur = getTask(id);
  if (!cur) return err('not found', 404);

  const done = cur.status !== 'done';
  db.prepare('UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?').run(
    done ? 'done' : 'open', done ? new Date().toISOString() : null, id
  );
  const updated = getTask(id);
  if (done) {
    spawnNextOccurrence(updated);
    recordTaskDone(updated);
  } else {
    // Undoing the completion also undoes what it created.
    unspawnNextOccurrence(updated);
    removeTaskDone(updated.id);
  }
  return json(updated);
}
