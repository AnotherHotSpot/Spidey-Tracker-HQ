import { db } from '@/backend/db';
import { dateStr, addDays, monthStr } from '@/backend/lib/dates';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Weekly review over the last 7 days (ending today).
export async function GET() {
  const end = dateStr();
  const start = addDays(end, -6);
  const month = monthStr();

  // Attendance
  const att = db
    .prepare(
      `SELECT attendance_status s, COUNT(*) n FROM occurrences
        WHERE date BETWEEN ? AND ? GROUP BY attendance_status`
    )
    .all(start, end);
  const counts = Object.fromEntries(att.map((r) => [r.s, r.n]));
  const attended = counts.attended || 0;
  const missed = counts.missed || 0;
  const decided = attended + missed;

  // Spending (month-to-date vs budgets)
  const spent = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND substr(date,1,7)=?`).get(month).s;
  const income = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='income' AND substr(date,1,7)=?`).get(month).s;
  const budgetTotal = db.prepare(`SELECT COALESCE(SUM(limit_amount),0) s FROM budgets WHERE month=?`).get(month).s;
  const weekSpent = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND date BETWEEN ? AND ?`).get(start, end).s;

  // Tasks
  const completed = db.prepare(`SELECT COUNT(*) n FROM tasks WHERE status='done' AND substr(completed_at,1,10) BETWEEN ? AND ?`).get(start, end).n;
  const overdueOpen = db.prepare(`SELECT COUNT(*) n FROM tasks WHERE status='open' AND substr(due_date,1,10) < ?`).get(end).n;

  // Habits — days done this week + current streak
  const habits = db.prepare('SELECT * FROM habits WHERE active=1 ORDER BY id').all().map((h) => {
    const days = db.prepare(`SELECT COUNT(*) n FROM habit_logs WHERE habit_id=? AND done=1 AND date BETWEEN ? AND ?`).get(h.id, start, end).n;
    return { name: h.name, days };
  });

  return json({
    start, end,
    attendance: { attended, missed, pending: counts.pending || 0, rate: decided ? Math.round((attended / decided) * 100) : null },
    spending: { weekSpent, monthSpent: spent, income, budgetTotal, month },
    tasks: { completed, overdueOpen },
    habits,
  });
}
