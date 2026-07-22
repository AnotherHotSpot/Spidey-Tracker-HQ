// Backfill productivity history from existing HQ data, so the tracker has
// history on day one instead of starting empty.
//
//   npm run backfill                    # everything
//   npm run backfill -- --since 2026-01-01
//
// Idempotent: every emitted event carries the same dedupe_key the live hooks
// use, so re-running (or later re-completing the same task) never duplicates.
import { db } from './db.js';
import { recordActivity, syncAttendanceActivity } from './lib/activity.js';
import { recomputeAll } from './lib/productivity.js';
import { dt, parseLocal, ymd } from './lib/scoring.js';

export function runBackfill(since = '0000-01-01') {
  const stats = { created: 0, skipped: 0 };
  const tally = (row) => (row ? stats.created++ : stats.skipped++);

  // Completed tasks — completed_at is a UTC ISO string; convert to local.
  const tasks = db
    .prepare(`SELECT * FROM tasks WHERE status = 'done'`)
    .all();
  for (const t of tasks) {
    const when = t.completed_at
      ? dt(new Date(t.completed_at))
      : `${(t.due_date || t.created_at || '').slice(0, 10) || ymd(new Date())} 12:00:00`;
    if (when.slice(0, 10) < since) continue;
    tally(recordActivity({
      source: 'tasks',
      event_type: 'task.completed',
      entity_id: t.id,
      occurred_at: when,
      metadata: { priority: t.priority || 'med', title: t.title, backfilled: true },
    }));
  }

  // Attended occurrences (classes, medical + other appointments).
  const occs = db
    .prepare(`SELECT * FROM occurrences WHERE attendance_status = 'attended' AND date >= ?`)
    .all(since);
  for (const o of occs) tally(syncAttendanceActivity(o, 'attended'));

  // Transactions — the act of tracking money, at the transaction's own date
  // (historical, so no present-week spike).
  const txs = db.prepare(`SELECT * FROM transactions WHERE date >= ?`).all(since);
  for (const tx of txs) {
    tally(recordActivity({
      source: 'budget',
      event_type: 'budget.entry_logged',
      entity_id: tx.id,
      occurred_at: `${tx.date} 12:00:00`,
      metadata: { amount: tx.amount, category: tx.category, type: tx.type, backfilled: true },
    }));
  }

  // Habit check-ins.
  const logs = db
    .prepare(
      `SELECT l.*, h.name FROM habit_logs l JOIN habits h ON h.id = l.habit_id
        WHERE l.done = 1 AND l.date >= ?`
    )
    .all(since);
  for (const l of logs) {
    tally(recordActivity({
      source: 'habits',
      event_type: 'habit.checked',
      entity_id: l.habit_id,
      occurred_at: `${l.date} 12:00:00`,
      metadata: { date: l.date, name: l.name, backfilled: true },
      dedupe_key: `habits:habit.checked:${l.habit_id}:${l.date}`,
    }));
  }

  const snapshots = recomputeAll();
  return { ...stats, snapshots };
}

// CLI entry.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const i = process.argv.indexOf('--since');
  const since = i > -1 ? process.argv[i + 1] : '0000-01-01';
  if (since !== '0000-01-01' && Number.isNaN(parseLocal(since).getTime())) {
    console.error('Invalid --since date; use YYYY-MM-DD');
    process.exit(1);
  }
  const r = runBackfill(since);
  console.log(`Backfill complete: ${r.created} events created, ${r.skipped} already existed, ${r.snapshots} snapshots rebuilt.`);
}
