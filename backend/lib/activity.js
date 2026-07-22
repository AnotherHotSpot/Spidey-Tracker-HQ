// The single entry point for auto-logged productivity activity.
// Everything the tracker knows arrives through recordActivity(); nothing else
// writes to activity_events. Idempotency comes from dedupe_key (UNIQUE):
// terminal events use `source:event_type:entity_id`, so double-fires and
// backfill re-runs are structurally impossible.
import { db } from '../db.js';
import { weightFor, dt, shiftPeriod } from './scoring.js';
import { updateSnapshotsFor, goalProgress, recomputeAll } from './productivity.js';
import { addNotification } from './notify.js';
import { emit } from '../os/events.js';

// cadence → period-math key. Duplicated from goals.js (small, stable) rather
// than imported: goals.js imports THIS module, and a back-import would cycle.
const CADENCE_PERIOD = { weekly: 'week', monthly: 'month', yearly: 'year' };
const MILESTONES = [25, 50, 75]; // sub-100 nudges; 100% is the “met” celebration

export function recordActivity({
  source,
  event_type,
  occurred_at = dt(new Date()),
  entity_id = null,
  project_id = null,
  goal_id = null,
  duration_minutes = null,
  weight = null,
  metadata = null,
  actor = 'user', // who caused it — flows to the os_events bus
  // undefined → derive from entity; explicit null → repeatable (no dedupe)
  dedupe_key = undefined,
}) {
  if (!source || !event_type) return null;
  const key =
    dedupe_key !== undefined
      ? dedupe_key
      : entity_id != null
        ? `${source}:${event_type}:${entity_id}`
        : null;
  const w = weight ?? weightFor(event_type, metadata || {});

  const info = db
    .prepare(
      `INSERT OR IGNORE INTO activity_events
         (occurred_at, source, event_type, entity_id, project_id, goal_id,
          weight, duration_minutes, metadata_json, dedupe_key)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      occurred_at, source, event_type, entity_id, project_id, goal_id,
      w, duration_minutes, metadata ? JSON.stringify(metadata) : null, key
    );
  if (!info.changes) return null; // deduped — already logged

  const row = db.prepare('SELECT * FROM activity_events WHERE id = ?').get(info.lastInsertRowid);
  try { updateSnapshotsFor(row.occurred_at); } catch { /* snapshots are disposable */ }
  emit({
    source,
    kind: event_type,
    actor,
    ref: entity_id != null ? { type: source, id: entity_id } : null,
    payload: metadata,
  });
  return row;
}

/**
 * State reversals (task reopened, attendance changed away from attended,
 * habit unchecked) remove the event so the score always reflects current
 * truth. Re-doing the action re-logs cleanly.
 */
export function removeActivity(dedupeKey) {
  const row = db.prepare('SELECT * FROM activity_events WHERE dedupe_key = ?').get(dedupeKey);
  if (!row) return false;
  db.prepare('DELETE FROM activity_events WHERE id = ?').run(row.id);
  try { updateSnapshotsFor(row.occurred_at); } catch { /* ignore */ }
  // The score forgets (current truth); the bus remembers (append-only history).
  emit({
    source: row.source,
    kind: `${row.event_type}.undone`,
    ref: row.entity_id != null ? { type: row.source, id: row.entity_id } : null,
    payload: { activity_id: row.id },
  });
  return true;
}

/**
 * Remove one activity event by its row id — used to undo a single manual
 * goal-progress point from the Goals detail timeline (those are repeatable, so
 * there is no dedupe key to target). Same score/bus semantics as removeActivity.
 */
export function removeActivityById(id) {
  const row = db.prepare('SELECT * FROM activity_events WHERE id = ?').get(id);
  if (!row) return false;
  db.prepare('DELETE FROM activity_events WHERE id = ?').run(row.id);
  try { updateSnapshotsFor(row.occurred_at); } catch { /* ignore */ }
  emit({
    source: row.source,
    kind: `${row.event_type}.undone`,
    ref: row.entity_id != null ? { type: row.source, id: row.entity_id } : null,
    payload: { activity_id: row.id },
  });
  return true;
}

// ---- convenience hooks used by routes ----------------------------------

export function recordTaskDone(task) {
  return recordActivity({
    source: 'tasks',
    event_type: 'task.completed',
    entity_id: task.id,
    metadata: { priority: task.priority || 'med', title: task.title, due_date: task.due_date || null },
  });
}
export function removeTaskDone(taskId) {
  return removeActivity(`tasks:task.completed:${taskId}`);
}

function attendanceShape(occ) {
  if (occ.source_type === 'class') return { source: 'classes', event_type: 'class.attended' };
  const ev = db.prepare('SELECT category FROM events WHERE id = ?').get(occ.source_id);
  return ev?.category === 'medical'
    ? { source: 'medical', event_type: 'medical.appointment_attended' }
    : { source: 'events', event_type: 'event.attended' };
}

export function syncAttendanceActivity(occ, status) {
  const { source, event_type } = attendanceShape(occ);
  const key = `${source}:${event_type}:${occ.id}`;
  if (status === 'attended') {
    let duration = null;
    if (occ.start_time && occ.end_time) {
      const [sh, sm] = occ.start_time.split(':').map(Number);
      const [eh, em] = occ.end_time.split(':').map(Number);
      duration = Math.max(0, eh * 60 + em - (sh * 60 + sm)) || null;
    }
    return recordActivity({
      source, event_type,
      entity_id: occ.id,
      occurred_at: `${occ.date} ${occ.end_time || occ.start_time || '12:00'}:00`.slice(0, 19),
      duration_minutes: duration,
      metadata: { title: occ.title },
      dedupe_key: key,
    });
  }
  return removeActivity(key);
}

// A crossed %-milestone (25/50/75) fires a one-time Jarvis nudge. `milestone_pct`
// records the highest already announced so a tick never repeats one; it resets
// to 0 on rollover and is pinned to 100 the moment a goal is met.
function checkMilestone(g, current) {
  if (!g.target_value) return;
  const pct = (current / g.target_value) * 100;
  let reached = g.milestone_pct || 0;
  for (const m of MILESTONES) if (pct >= m && m > reached) reached = m;
  if (reached <= (g.milestone_pct || 0)) return;
  db.prepare('UPDATE goals SET milestone_pct = ? WHERE id = ?').run(reached, g.id);
  addNotification({
    kind: 'info',
    title: `${reached}% — ${g.title}`,
    body: `${current} / ${g.target_value}. Keep the ember lit.`,
    ref_type: 'goal',
    ref_id: g.id,
  });
  emit({
    source: 'goals', kind: 'goal.milestone', actor: 'system',
    ref: { type: 'goal', id: g.id },
    payload: { pct: reached, current, target: g.target_value, title: g.title },
  });
}

// A goal's period has ended: bank the result in the goal_periods ledger (the
// only record of past windows), then either re-arm the next window (recurring)
// or freeze it as met/missed.
function rollOrFinalize(g, current, today) {
  const met = current >= g.target_value ? 1 : 0;
  db.prepare(
    `INSERT OR IGNORE INTO goal_periods
       (goal_id, period_start, period_end, target_value, final_value, met)
     VALUES (?,?,?,?,?,?)`
  ).run(g.id, g.period_start, g.period_end, g.target_value, current, met);

  if (g.recurring) {
    const period = CADENCE_PERIOD[g.cadence] || 'week';
    let r = shiftPeriod(period, g.period_start, 1);
    for (let guard = 0; r.end < today && guard < 520; guard++) r = shiftPeriod(period, r.start, 1);
    db.prepare(
      `UPDATE goals SET status='active', period_start=?, period_end=?, milestone_pct=0 WHERE id=?`
    ).run(r.start, r.end, g.id);
    removeActivity(`goals:goal.met:${g.id}`); // the fresh window earns its own met
    emit({
      source: 'goals', kind: 'goal.rolled', actor: 'system',
      ref: { type: 'goal', id: g.id },
      payload: { title: g.title, met: !!met, period_start: r.start, period_end: r.end },
    });
  } else {
    db.prepare(`UPDATE goals SET status=? WHERE id=?`).run(met ? 'met' : 'missed', g.id);
    if (!met) removeActivity(`goals:goal.met:${g.id}`); // no stale bonus on a missed goal
  }
}

/**
 * Promote goals whose progress crossed the target to 'met' (with a scored
 * goal.met event + celebration), fire sub-100 milestone nudges, and close out
 * goals whose period has ended — re-arming recurring ones into the next window.
 */
export function refreshGoalStatuses(now = new Date()) {
  const today = dt(now).slice(0, 10);
  const goals = db
    .prepare(`SELECT * FROM goals WHERE status IN ('active', 'met')`)
    .all();
  for (const g of goals) {
    const { current } = goalProgress(g);
    const periodClosed = g.period_end && g.period_end < today;

    if (g.status === 'active' && current >= g.target_value) {
      db.prepare(`UPDATE goals SET status = 'met', milestone_pct = 100 WHERE id = ?`).run(g.id);
      recordActivity({
        source: 'manual',
        event_type: 'goal.met',
        entity_id: g.id,
        goal_id: g.id,
        project_id: g.project_id || null,
        actor: 'system',
        metadata: { title: g.title },
        dedupe_key: `goals:goal.met:${g.id}`,
      });
      addNotification({
        kind: 'info',
        title: `Goal met: ${g.title} 🎉`,
        body: `${current} / ${g.target_value} — nice work.`,
        ref_type: 'goal',
        ref_id: g.id,
      });
    } else if (g.status === 'active') {
      checkMilestone(g, current);
    } else if (g.status === 'met' && current < g.target_value && !periodClosed) {
      // A check-in/progress point was undone — honest score, honest status.
      db.prepare(`UPDATE goals SET status = 'active' WHERE id = ?`).run(g.id);
      removeActivity(`goals:goal.met:${g.id}`);
    }

    if (periodClosed) rollOrFinalize(g, current, today);
  }
}

export { recomputeAll };
