import { db } from '@/backend/db';
import { dateStr, addDays, monthStr, localDayRangeUtc } from '@/backend/lib/dates';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Weekly review over the last 7 days (ending today).
export async function GET() {
  const end = dateStr();
  const start = addDays(end, -6);
  const month = monthStr();

  // Attendance. Scoped to CLASSES: this was counting every occurrence, so a
  // missed dentist appointment dragged down the same percentage the Classes
  // tab reports as class attendance (that summary has always filtered on
  // source_type). Appointments are still reported — separately, where they
  // can't be mistaken for coursework.
  const tally = (sourceType) => {
    const rows = db
      .prepare(
        `SELECT attendance_status s, COUNT(*) n FROM occurrences
          WHERE source_type = ? AND date BETWEEN ? AND ? GROUP BY attendance_status`
      )
      .all(sourceType, start, end);
    const c = Object.fromEntries(rows.map((r) => [r.s, r.n]));
    const attended = c.attended || 0;
    const missed = c.missed || 0;
    const decided = attended + missed;
    return {
      attended, missed,
      pending: c.pending || 0,
      rate: decided ? Math.round((attended / decided) * 100) : null,
    };
  };
  const classAtt = tally('class');
  const eventAtt = tally('event');

  // Spending (month-to-date vs budgets)
  const spent = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND substr(date,1,7)=?`).get(month).s;
  const income = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='income' AND substr(date,1,7)=?`).get(month).s;
  const budgetTotal = db.prepare(`SELECT COALESCE(SUM(limit_amount),0) s FROM budgets WHERE month=?`).get(month).s;
  const weekSpent = db.prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND date BETWEEN ? AND ?`).get(start, end).s;

  // Tasks. completed_at is a UTC ISO string and `start`/`end` are local days,
  // so the window is converted rather than string-sliced — see localDayRangeUtc.
  const { fromIso, toIso } = localDayRangeUtc(start, end);
  const completed = db
    .prepare(`SELECT COUNT(*) n FROM tasks WHERE status='done' AND completed_at >= ? AND completed_at < ?`)
    .get(fromIso, toIso).n;
  const overdueOpen = db.prepare(`SELECT COUNT(*) n FROM tasks WHERE status='open' AND substr(due_date,1,10) < ?`).get(end).n;

  // Habits — days done this week + current streak
  const habits = db.prepare('SELECT * FROM habits WHERE active=1 ORDER BY id').all().map((h) => {
    const days = db.prepare(`SELECT COUNT(*) n FROM habit_logs WHERE habit_id=? AND done=1 AND date BETWEEN ? AND ?`).get(h.id, start, end).n;
    return { name: h.name, days };
  });

  return json({
    start, end,
    attendance: classAtt,   // classes only — the rate the Classes tab reports
    appointments: eventAtt, // kept separate so it cannot skew coursework
    spending: { weekSpent, monthSpent: spent, income, budgetTotal, month },
    tasks: { completed, overdueOpen },
    habits,
  });
}
