import { db } from '@/backend/db';
import { dateStr, addDays } from '@/backend/lib/dates';
import { json, err, body } from '@/lib/http';
import { hasLog, streak } from '@/backend/lib/habits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const t = dateStr();
  const habits = db.prepare('SELECT * FROM habits WHERE active = 1 ORDER BY id').all();
  const last7 = Array.from({ length: 7 }, (_, i) => addDays(t, -(6 - i)));
  return json(
    habits.map((h) => ({
      id: h.id,
      name: h.name,
      doneToday: !!hasLog(h.id, t),
      streak: streak(h.id),
      week: last7.map((d) => ({ date: d, done: !!hasLog(h.id, d) })),
    }))
  );
}

export async function POST(req) {
  const input = await body(req);
  if (!input.name) return err('name required');
  const id = db.prepare('INSERT INTO habits (name) VALUES (?)').run(input.name).lastInsertRowid;
  return json(db.prepare('SELECT * FROM habits WHERE id = ?').get(id), { status: 201 });
}
