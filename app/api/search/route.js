import { db } from '@/backend/db';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/search?q=... — global search across the main record types.
export async function GET(req) {
  const term = (q(req).q || '').trim();
  if (!term) return json({ classes: [], events: [], tasks: [], transactions: [] });
  const like = `%${term}%`;

  const classes = db
    .prepare('SELECT id, name, location FROM classes WHERE name LIKE ? OR location LIKE ? LIMIT 8')
    .all(like, like);
  const events = db
    .prepare('SELECT id, title, datetime_start, location FROM events WHERE title LIKE ? OR location LIKE ? OR notes LIKE ? ORDER BY datetime_start DESC LIMIT 8')
    .all(like, like, like);
  const tasks = db
    .prepare('SELECT id, title, due_date, status FROM tasks WHERE title LIKE ? OR notes LIKE ? LIMIT 8')
    .all(like, like);
  const transactions = db
    .prepare('SELECT id, date, amount, type, category, note FROM transactions WHERE category LIKE ? OR note LIKE ? ORDER BY date DESC LIMIT 8')
    .all(like, like);
  const people = db
    .prepare('SELECT id, name, nickname FROM people WHERE name LIKE ? OR nickname LIKE ? OR tags LIKE ? OR notes LIKE ? LIMIT 8')
    .all(like, like, like, like);

  return json({ classes, events, tasks, transactions, people });
}
