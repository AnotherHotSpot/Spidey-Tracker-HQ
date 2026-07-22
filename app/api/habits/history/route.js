import { db } from '@/backend/db';
import { dateStr, addDays } from '@/backend/lib/dates';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/habits/history?days=365 — done-dates per habit for the heatmap.
export async function GET(req) {
  const days = Math.min(Math.max(parseInt(q(req).days, 10) || 365, 7), 730);
  const since = addDays(dateStr(), -(days - 1));
  const rows = db
    .prepare('SELECT habit_id, date FROM habit_logs WHERE done = 1 AND date >= ? ORDER BY date')
    .all(since);
  const byHabit = {};
  for (const r of rows) (byHabit[r.habit_id] ||= []).push(r.date);
  return json({ since, until: dateStr(), byHabit });
}
