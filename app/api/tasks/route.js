import { listTasks, createTask, validateTask } from '@/backend/lib/tasks';
import { json, err, q, body } from '@/lib/http';

// Every HQ route reads SQLite through node:sqlite and must never be statically
// optimised or cached — this is a live, single-user database.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  return json(listTasks(q(req)));
}

export async function POST(req) {
  const input = await body(req);
  if (!input.title) return err('title required');
  const invalid = validateTask(input);
  if (invalid) return err(invalid);
  return json(createTask(input), { status: 201 });
}
