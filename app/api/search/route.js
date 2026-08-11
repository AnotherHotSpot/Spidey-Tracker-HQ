import { db } from '@/backend/db';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EMPTY = { classes: [], events: [], tasks: [], transactions: [], people: [] };

/**
 * Escape the characters SQLite's LIKE treats as wildcards.
 * Without this, searching for "50%" matched every row (the % is a wildcard)
 * and "a_b" matched "axb" — the query silently meant something other than what
 * was typed. Paired with `ESCAPE '\'` on every LIKE below.
 */
const likeTerm = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// GET /api/search?q=... — global search across the main record types.
export async function GET(req) {
  const term = (q(req).q || '').trim();
  // Was missing `people`, so the empty-query shape differed from the populated
  // one and any consumer reading `.people.length` broke on a blank search.
  if (!term) return json(EMPTY);
  const like = likeTerm(term);

  const classes = db
    .prepare("SELECT id, name, location FROM classes WHERE name LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' LIMIT 8")
    .all(like, like);
  const events = db
    .prepare("SELECT id, title, datetime_start, location FROM events WHERE title LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' ORDER BY datetime_start DESC LIMIT 8")
    .all(like, like, like);
  const tasks = db
    .prepare("SELECT id, title, due_date, status FROM tasks WHERE title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' LIMIT 8")
    .all(like, like);
  const transactions = db
    .prepare("SELECT id, date, amount, type, category, note FROM transactions WHERE category LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' ORDER BY date DESC LIMIT 8")
    .all(like, like);
  const people = db
    .prepare("SELECT id, name, nickname FROM people WHERE name LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' LIMIT 8")
    .all(like, like, like, like);

  return json({ classes, events, tasks, transactions, people });
}
