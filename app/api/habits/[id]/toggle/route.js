import { db } from '@/backend/db';
import { dateStr } from '@/backend/lib/dates';
import { recordActivity, removeActivity } from '@/backend/lib/activity';
import { json, body } from '@/lib/http';
import { streak } from '@/backend/lib/habits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req, { params }) {
  const { id } = await params;
  const input = await body(req);
  const date = input.date || dateStr();
  const existing = db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ?').get(id, date);
  const dedupe = `habits:habit.checked:${id}:${date}`;
  if (existing) {
    db.prepare('DELETE FROM habit_logs WHERE habit_id = ? AND date = ?').run(id, date);
    removeActivity(dedupe); // unchecked — keep the score honest
  } else {
    db.prepare('INSERT INTO habit_logs (habit_id, date, done) VALUES (?, ?, 1)').run(id, date);
    const habit = db.prepare('SELECT name FROM habits WHERE id = ?').get(id);
    recordActivity({
      source: 'habits',
      event_type: 'habit.checked',
      entity_id: Number(id),
      occurred_at: `${date} 12:00:00`,
      metadata: { date, name: habit?.name },
      dedupe_key: dedupe,
    });
  }
  return json({ date, done: !existing, streak: streak(id) });
}
