// Time-based engine: flips ended meetings to 'pending', fires reminders, and
// runs the daily productivity close (budget weeks, goal statuses). Runs every
// minute via node-cron. All state changes are idempotent (guarded by flags) so
// restarts don't double-fire.
//
// NOTE: absence emails are NOT sent from here (or anywhere) — sending happens
// in the user's own mail app via a mailto: draft from the review queue. See
// lib/attendance.js.
import cron from 'node-cron';
import { db, getSetting } from '../db.js';
import { dateStr, timeStr, addDays } from './dates.js';
import { addNotification } from './notify.js';
import { recordActivity, refreshGoalStatuses } from './activity.js';
import { weekStart, ymd } from './scoring.js';

function parseLocalDT(str, fallbackTime = '09:00') {
  const date = str.slice(0, 10);
  const time = str.length > 10 ? str.slice(11, 16) : fallbackTime;
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh || 0, mm || 0);
}

// Ended class/appointment occurrences become 'pending' (today + yesterday only,
// so we never flood on historical seed data).
function markPending() {
  const today = dateStr();
  const now = timeStr();
  const since = addDays(today, -1);
  const rows = db
    .prepare(
      `SELECT * FROM occurrences
        WHERE attendance_status = 'upcoming'
          AND date >= ? AND (date < ? OR (date = ? AND end_time IS NOT NULL AND end_time <= ?))`
    )
    .all(since, today, today, now);
  for (const o of rows) {
    db.prepare(`UPDATE occurrences SET attendance_status = 'pending', notified = 1 WHERE id = ?`).run(o.id);
    if (!o.notified) {
      addNotification({
        kind: 'attendance',
        title: 'Confirm attendance',
        body: `${o.title} — did you attend?`,
        ref_type: 'occurrence',
        ref_id: o.id,
      });
    }
  }
}

function fireReminders() {
  if (getSetting('reminders_enabled', '1') === '0') return;
  const nowMs = Date.now();

  // Appointment reminders.
  const events = db
    .prepare(`SELECT * FROM events WHERE reminder_fired = 0 AND datetime_start >= ?`)
    .all(addDays(dateStr(), -1) + ' 00:00');
  for (const e of events) {
    const start = parseLocalDT(e.datetime_start);
    const lead = Number(e.reminder_lead ?? 30);
    const remindAt = start.getTime() - lead * 60000;
    if (nowMs >= remindAt && nowMs <= start.getTime() + 60000) {
      addNotification({
        kind: 'reminder',
        title: e.title,
        body: `Starts at ${e.datetime_start.slice(11, 16)}${e.location ? ' · ' + e.location : ''}`,
        ref_type: 'event',
        ref_id: e.id,
      });
      db.prepare('UPDATE events SET reminder_fired = 1 WHERE id = ?').run(e.id);
    }
  }

  // Task deadline reminders.
  const tasks = db
    .prepare(`SELECT * FROM tasks WHERE status = 'open' AND reminder_fired = 0 AND due_date IS NOT NULL`)
    .all();
  for (const t of tasks) {
    const due = parseLocalDT(t.due_date, '09:00');
    const lead = Number(t.reminder_lead ?? 1440); // default 1 day
    const remindAt = due.getTime() - lead * 60000;
    if (nowMs >= remindAt && nowMs <= due.getTime() + 24 * 3600000) {
      addNotification({
        kind: 'reminder',
        title: `Task due: ${t.title}`,
        body: `Due ${t.due_date}`,
        ref_type: 'task',
        ref_id: t.id,
      });
      db.prepare('UPDATE tasks SET reminder_fired = 1 WHERE id = ?').run(t.id);
    }
  }
}

function tick() {
  try {
    markPending();
    fireReminders();
  } catch (e) {
    console.warn('[scheduler] tick error:', e.message);
  }
}

// Week close (Monday 00:05): for each category that stayed under its pro-rated
// weekly budget last week, log a budget.under_target win. Idempotent per
// (category, week) so restarts and catch-up runs never double-count.
function closeLastWeek() {
  const lastMon = weekStart(new Date());
  lastMon.setDate(lastMon.getDate() - 7);
  const wkStart = ymd(lastMon);
  const wkEnd = addDays(wkStart, 6);
  const month = wkEnd.slice(0, 7); // attribute the week to its ending month
  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();

  const budgets = db.prepare('SELECT * FROM budgets WHERE month = ?').all(month);
  for (const b of budgets) {
    if (!b.limit_amount) continue;
    const weekly = b.limit_amount * (7 / daysInMonth);
    const spent = db
      .prepare(
        `SELECT COALESCE(SUM(amount),0) s FROM transactions
          WHERE type='expense' AND category=? AND date BETWEEN ? AND ?`
      )
      .get(b.category, wkStart, wkEnd).s;
    if (spent <= weekly) {
      recordActivity({
        source: 'budget',
        event_type: 'budget.under_target',
        occurred_at: `${wkEnd} 23:59:00`,
        actor: 'scheduler',
        metadata: { category: b.category, spent, weekly_budget: Math.round(weekly * 100) / 100 },
        dedupe_key: `budget:budget.under_target:${b.category}:${wkStart}`,
      });
    }
  }
}

function dailyProductivity() {
  try {
    closeLastWeek(); // idempotent — safe to run daily, not just Mondays
    refreshGoalStatuses();
  } catch (e) {
    console.warn('[scheduler] productivity error:', e.message);
  }
}

export function startScheduler() {
  cron.schedule('* * * * *', tick);
  cron.schedule('7 0 * * *', dailyProductivity); // just after midnight
  setTimeout(tick, 4000); // catch-up shortly after boot
  setTimeout(dailyProductivity, 8000);
  // Warm the world-news cache: the exact fetch the Today view makes on first
  // paint, just moved earlier, so an early "what's going on in the world?" is
  // answered from cache instead of waiting on four RSS feeds. No new network
  // exception — same feeds, same cache, one fetch per launch.
  setTimeout(() => {
    import('./news.js').then((m) => m.getNews())
      .catch((e) => console.warn('[scheduler] news prewarm failed:', e.message));
  }, 6000);
  import('../os/jobs.js').then((m) => m.startOsJobs()).catch((e) =>
    console.warn('[scheduler] os jobs failed to start:', e.message));
  console.log('  scheduler running (reminders, attendance, productivity close)');
}
