import { db, getSetting } from '@/backend/db';
import { dateStr, monthStr, timeStr } from '@/backend/lib/dates';
import { json } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/today — the command-center aggregate for the landing screen.
export async function GET() {
  const today = dateStr();
  const month = monthStr();
  const now = timeStr();

  // Today's schedule (classes + appointments), ordered by start time.
  const schedule = db
    .prepare(
      `SELECT id, source_type, source_id, title, location, start_time, end_time,
              attendance_status
         FROM occurrences
        WHERE date = ?
        ORDER BY COALESCE(start_time, '99:99')`
    )
    .all(today);

  // Anything awaiting an attendance decision (end time passed, still pending).
  const pendingAttendance = db
    .prepare(
      `SELECT id, source_type, source_id, title, location, date, start_time, end_time
         FROM occurrences
        WHERE attendance_status = 'pending'
        ORDER BY date DESC, COALESCE(end_time, '99:99') DESC`
    )
    .all();

  // Tasks: due today, plus anything overdue and still open.
  const dueToday = db
    .prepare(
      `SELECT id, title, due_date, priority, class_id, status
         FROM tasks
        WHERE status = 'open' AND substr(due_date, 1, 10) = ?
        ORDER BY priority = 'high' DESC, priority = 'med' DESC`
    )
    .all(today);
  const overdue = db
    .prepare(
      `SELECT id, title, due_date, priority, class_id, status
         FROM tasks
        WHERE status = 'open' AND substr(due_date, 1, 10) < ?
        ORDER BY due_date ASC`
    )
    .all(today);

  // Budget snapshot for the current month.
  const income =
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM transactions
          WHERE type = 'income' AND substr(date, 1, 7) = ?`
      )
      .get(month).s || 0;
  const spent =
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM transactions
          WHERE type = 'expense' AND substr(date, 1, 7) = ?`
      )
      .get(month).s || 0;

  const budgetRows = db
    .prepare(
      `SELECT b.category, b.limit_amount AS limit_amount,
              COALESCE(t.spent, 0) AS spent
         FROM budgets b
         LEFT JOIN (
           SELECT category, SUM(amount) AS spent
             FROM transactions
            WHERE type = 'expense' AND substr(date, 1, 7) = ?
            GROUP BY category
         ) t ON t.category = b.category
        WHERE b.month = ?
        ORDER BY (COALESCE(t.spent, 0) / b.limit_amount) DESC`
    )
    .all(month, month)
    .map((r) => ({
      ...r,
      pct: r.limit_amount ? Math.round((r.spent / r.limit_amount) * 100) : 0,
    }));

  const totalLimit = budgetRows.reduce((a, b) => a + b.limit_amount, 0);

  // Absence emails awaiting review/approval.
  const emailQueue = db
    .prepare(
      `SELECT id, recipient, subject, body, mode, occurrence_id
         FROM email_log
        WHERE status = 'queued'
        ORDER BY created_at DESC`
    )
    .all();

  // Habits with today's completion state.
  const habits = db
    .prepare(
      `SELECT h.id, h.name,
              CASE WHEN l.done = 1 THEN 1 ELSE 0 END AS done
         FROM habits h
         LEFT JOIN habit_logs l ON l.habit_id = h.id AND l.date = ?
        WHERE h.active = 1
        ORDER BY h.id`
    )
    .all(today);

  // Next meeting with a join link (a URL in its location or the event notes).
  const urlRe = /(https?:\/\/[^\s"'<>]+)/i;
  const upcoming = db
    .prepare(
      `SELECT title, date, start_time, location, source_type, source_id
         FROM occurrences
        WHERE date > ? OR (date = ? AND (end_time IS NULL OR end_time >= ?))
        ORDER BY date, COALESCE(start_time, '99:99') LIMIT 40`
    )
    .all(today, today, now);
  let nextMeeting = null;
  for (const o of upcoming) {
    let link = (o.location || '').match(urlRe)?.[1] || null;
    if (!link && o.source_type === 'event') {
      const ev = db.prepare('SELECT location, notes FROM events WHERE id = ?').get(o.source_id);
      link = `${ev?.location || ''} ${ev?.notes || ''}`.match(urlRe)?.[1] || null;
    }
    if (link) {
      // Unwrap Google Calendar redirect links to the direct meeting URL.
      if (link.includes('google.com/url?')) {
        try {
          const qq = new URL(link).searchParams.get('q');
          if (qq) link = qq;
        } catch { /* keep original */ }
      }
      nextMeeting = { title: o.title, date: o.date, start_time: o.start_time, url: link };
      break;
    }
  }

  // People to reconnect with — no contact logged in 21+ days.
  const reconnect = db
    .prepare(
      `SELECT p.id, p.name, p.created_at,
              (SELECT MAX(date) FROM interactions WHERE person_id = p.id) AS last_note,
              (SELECT COUNT(*) FROM interactions WHERE person_id = p.id) AS notes,
              (SELECT COUNT(*) FROM connections c WHERE c.person_a = p.id OR c.person_b = p.id) AS links
         FROM people p`
    )
    .all()
    .map((p) => {
      const ref = p.last_note || (p.created_at || '').slice(0, 10);
      const days = ref ? Math.floor((Date.now() - new Date(ref + 'T00:00').getTime()) / 86400000) : 999;
      return { id: p.id, name: p.name, days, last: p.last_note, worth: p.links > 0 || p.notes > 0 };
    })
    .filter((p) => p.worth && p.days >= 21)
    .sort((a, b) => b.days - a.days)
    .slice(0, 5);

  // Birthdays within the next 7 days.
  const todayD = new Date(today + 'T00:00');
  const birthdays = db
    .prepare(`SELECT id, name, birthday FROM people WHERE birthday IS NOT NULL AND birthday <> ''`)
    .all()
    .map((p) => {
      const [, mm, dd] = p.birthday.split('-');
      let next = new Date(todayD.getFullYear(), +mm - 1, +dd);
      if (next < todayD) next = new Date(todayD.getFullYear() + 1, +mm - 1, +dd);
      return { id: p.id, name: p.name, date: p.birthday, inDays: Math.round((next - todayD) / 86400000) };
    })
    .filter((p) => p.inDays >= 0 && p.inDays <= 7)
    .sort((a, b) => a.inDays - b.inDays);

  return json({
    date: today,
    now,
    userName: getSetting('user_name', 'there'),
    schedule,
    pendingAttendance,
    tasks: { dueToday, overdue },
    emailQueue,
    nextMeeting,
    reconnect,
    birthdays,
    budget: {
      month,
      income,
      spent,
      net: income - spent,
      totalLimit,
      categories: budgetRows,
    },
    habits,
  });
}
