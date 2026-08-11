// Productivity rollups. activity_events is the source of truth; snapshots are
// disposable caches so the home page never recomputes history.
import { db } from '../db.js';
import {
  scoreEvents, outputOf, weightFor, daySaturate,
  periodBounds, shiftPeriod, parseLocal, ymd,
  ewma, momentumIndex, ACUTE_HL, CHRONIC_HL, SERIES_DAYS,
} from './scoring.js';

// Below this many active days the chronic EWMA hasn't warmed enough to trust —
// we show a "finding your baseline" state instead of a jumpy index.
const NEW_BASELINE_MIN_DAYS = 5;

const safeParse = (s, fb) => { try { return JSON.parse(s) ?? fb; } catch { return fb; } };

export function eventsBetween(startDT, endDT) {
  return db
    .prepare(
      `SELECT source, weight, duration_minutes FROM activity_events
        WHERE occurred_at >= ? AND occurred_at < ?`
    )
    .all(startDT, endDT);
}

export function scoreBetween(startDT, endDT) {
  return scoreEvents(eventsBetween(startDT, endDT));
}

// ---- snapshots ---------------------------------------------------------

export function computeSnapshot(periodType, anchor) {
  const b = periodBounds(periodType, anchor);
  const rows = eventsBetween(b.startDT, b.endDT);
  const bySource = {};
  let minutes = 0;
  for (const r of rows) {
    const s = (bySource[r.source] ||= { score: 0, count: 0 });
    s.score += outputOf(r); // impact × effort, per row — so by-source sums to the total
    s.count += 1;
    minutes += Number(r.duration_minutes) || 0;
  }
  for (const v of Object.values(bySource)) v.score = Math.round(v.score * 1000) / 1000;
  const score = scoreEvents(rows);

  const goals = db
    .prepare(
      `SELECT * FROM goals
        WHERE status != 'archived' AND period_start <= ? AND period_end >= ?`
    )
    .all(b.end, b.start);
  let met = 0;
  for (const g of goals) {
    if (g.status === 'met' || goalProgress(g).current >= g.target_value) met++;
  }

  db.prepare(
    `INSERT INTO productivity_snapshots
       (period_type, period_start, period_end, score, event_count, active_minutes,
        by_source_json, goals_met, goals_total, computed_at)
     VALUES (?,?,?,?,?,?,?,?,?, datetime('now','localtime'))
     ON CONFLICT(period_type, period_start) DO UPDATE SET
       period_end=excluded.period_end, score=excluded.score,
       event_count=excluded.event_count, active_minutes=excluded.active_minutes,
       by_source_json=excluded.by_source_json, goals_met=excluded.goals_met,
       goals_total=excluded.goals_total, computed_at=excluded.computed_at`
  ).run(periodType, b.start, b.end, score, rows.length, minutes,
        JSON.stringify(bySource), met, goals.length);

  return db
    .prepare('SELECT * FROM productivity_snapshots WHERE period_type = ? AND period_start = ?')
    .get(periodType, b.start);
}

/** Refresh the week/month/year snapshots containing a given local datetime. */
export function updateSnapshotsFor(occurredAt) {
  const d = parseLocal(occurredAt);
  for (const p of ['week', 'month', 'year']) computeSnapshot(p, d);
}

/**
 * Re-derive every stored `weight` from the current impact ladder. Weights are a
 * cache of weightFor(event_type, metadata) — re-runnable so tuning the model
 * updates all history. (Effort/saturation are read-time, so they need no rewrite.)
 * Returns the number of rows whose weight actually changed.
 */
export function recomputeWeights() {
  const rows = db.prepare('SELECT id, event_type, metadata_json, weight FROM activity_events').all();
  const upd = db.prepare('UPDATE activity_events SET weight = ? WHERE id = ?');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      const w = weightFor(r.event_type, safeParse(r.metadata_json, {}));
      if (w !== r.weight) { upd.run(w, r.id); n++; }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

/** Rebuild every snapshot from raw events. Snapshots are always disposable. */
export function recomputeAll(now = new Date()) {
  recomputeWeights(); // apply the current model to all history before rolling up
  db.prepare('DELETE FROM productivity_snapshots').run();
  const first = db.prepare('SELECT MIN(occurred_at) m FROM activity_events').get().m;
  if (!first) return 0;
  let n = 0;
  for (const p of ['week', 'month', 'year']) {
    let { start } = periodBounds(p, parseLocal(first));
    const stop = ymd(now);
    for (let guard = 0; guard < 3000 && start <= stop; guard++) {
      computeSnapshot(p, parseLocal(start));
      start = shiftPeriod(p, start, 1).start;
      n++;
    }
  }
  return n;
}

// ---- goals --------------------------------------------------------------

export function goalProgress(goal) {
  const f = safeParse(goal.source_filter, {});
  const conds = ['occurred_at >= ?', 'occurred_at < ?'];
  const end = parseLocal(goal.period_end); end.setDate(end.getDate() + 1);
  const args = [`${goal.period_start} 00:00:00`, `${ymd(end)} 00:00:00`];
  if (Array.isArray(f.sources) && f.sources.length) {
    conds.push(`source IN (${f.sources.map(() => '?').join(',')})`);
    args.push(...f.sources);
  }
  if (Array.isArray(f.event_types) && f.event_types.length) {
    conds.push(`event_type IN (${f.event_types.map(() => '?').join(',')})`);
    args.push(...f.event_types);
  }
  // Narrow to specific rows of whatever the event_type refers to. The reason it
  // exists: a goal attached to ONE habit. Without it the only habit filter was
  // event_type = 'habit.checked', which counts every habit you own — so "20
  // PenTest+ sessions" would tick up when you checked "drink water".
  if (Array.isArray(f.entity_ids) && f.entity_ids.length) {
    conds.push(`entity_id IN (${f.entity_ids.map(() => '?').join(',')})`);
    args.push(...f.entity_ids);
  }
  if (goal.project_id) { conds.push('project_id = ?'); args.push(goal.project_id); }
  const where = conds.join(' AND ');

  // Goal meta-events never feed goal progress: check-ins are added separately
  // below (so they always count), and goal.met bonuses would otherwise make
  // "any activity" goals self-sustaining.
  const whereAuto = `${where} AND event_type NOT IN ('goal.progress', 'goal.met')`;

  // Manual "did it" check-ins tagged with this goal.
  const manualArgs = [goal.id, args[0], args[1]];
  const manual = db.prepare(
    `SELECT COALESCE(SUM(COALESCE(CAST(json_extract(metadata_json,'$.value') AS REAL), 1)), 0) v,
            COUNT(*) n
       FROM activity_events
      WHERE goal_id = ? AND event_type = 'goal.progress' AND occurred_at >= ? AND occurred_at < ?`
  ).get(...manualArgs);

  let current = 0;
  if (goal.metric_type === 'minutes') {
    current = db.prepare(`SELECT COALESCE(SUM(duration_minutes),0) v FROM activity_events WHERE ${whereAuto}`).get(...args).v
      + manual.v;
  } else if (goal.metric_type === 'currency') {
    current = db.prepare(
      `SELECT COALESCE(SUM(CAST(json_extract(metadata_json,'$.amount') AS REAL)),0) v
         FROM activity_events WHERE ${whereAuto}`
    ).get(...args).v + manual.v;
  } else if (goal.metric_type === 'percent') {
    const manualLatest = db.prepare(
      `SELECT json_extract(metadata_json,'$.value') v FROM activity_events
        WHERE goal_id = ? AND event_type = 'goal.progress' ORDER BY occurred_at DESC LIMIT 1`
    ).get(goal.id);
    if (manualLatest) {
      current = Number(manualLatest.v) || 0;
    } else {
      const row = db.prepare(
        `SELECT json_extract(metadata_json,'$.value') v FROM activity_events
          WHERE ${whereAuto} ORDER BY occurred_at DESC LIMIT 1`
      ).get(...args);
      current = Number(row?.v) || 0;
    }
  } else {
    current = db.prepare(`SELECT COUNT(*) v FROM activity_events WHERE ${whereAuto}`).get(...args).v
      + manual.v;
  }
  return { current: Math.round(current * 100) / 100 };
}

/** Goal + computed progress/pace fields for the UI. */
export function goalView(goal, now = new Date()) {
  const { current } = goalProgress(goal);
  const target = Number(goal.target_value) || 1;
  const progress_pct = Math.round((current / target) * 1000) / 10;
  const start = parseLocal(goal.period_start).getTime();
  const end = parseLocal(goal.period_end).getTime() + 24 * 3600000; // inclusive end day
  const elapsed_pct = Math.round(
    Math.min(1, Math.max(0, (now.getTime() - start) / (end - start))) * 1000
  ) / 10;
  const days_remaining = Math.max(0, Math.ceil((end - now.getTime()) / 86400000));
  const pace = progress_pct - elapsed_pct;
  const pace_status = progress_pct >= 100 ? 'met' : pace >= 5 ? 'ahead' : pace <= -5 ? 'behind' : 'on_track';
  const checked_today = !!db
    .prepare('SELECT 1 FROM activity_events WHERE dedupe_key = ?')
    .get(`goals:goal.progress:${goal.id}:${ymd(now)}`);
  const streak = goalStreak(goal.id, progress_pct >= 100);
  return { ...goal, current, progress_pct, elapsed_pct, days_remaining, pace_status, checked_today, streak };
}

/**
 * Consecutive met periods for a (typically recurring) goal, newest first,
 * counting the current window when it is already met. Powers the streak flame.
 */
export function goalStreak(goalId, currentMet = false) {
  const rows = db
    .prepare('SELECT met FROM goal_periods WHERE goal_id = ? ORDER BY period_start DESC')
    .all(goalId);
  let s = 0;
  for (const r of rows) { if (r.met) s++; else break; }
  return currentMet ? s + 1 : s;
}

/** Closed-period history for the detail view (newest first). */
export function goalPeriods(goalId, limit = 12) {
  return db
    .prepare(
      `SELECT period_start, period_end, target_value, final_value, met, closed_at
         FROM goal_periods WHERE goal_id = ? ORDER BY period_start DESC LIMIT ?`
    )
    .all(goalId, limit);
}

/** Manual progress points + met markers for this goal, newest first. Auto-tracked
 *  contributions match by source_filter (not goal_id) and so are not listed here —
 *  this is the log of what was entered by hand or by voice. */
export function goalTimeline(goalId, limit = 40) {
  return db
    .prepare(
      `SELECT id, occurred_at, event_type, metadata_json
         FROM activity_events
        WHERE goal_id = ? AND event_type IN ('goal.progress', 'goal.met')
        ORDER BY occurred_at DESC, id DESC LIMIT ?`
    )
    .all(goalId, limit)
    .map((r) => {
      const meta = safeParse(r.metadata_json, {});
      return {
        id: r.id,
        occurred_at: r.occurred_at,
        event_type: r.event_type,
        value: meta.value ?? null,
        mode: meta.mode ?? null,
        note: meta.note ?? null,
      };
    });
}

// ---- home-page summary ---------------------------------------------------

export function streakDays(now = new Date()) {
  const days = db
    .prepare(
      `SELECT DISTINCT substr(occurred_at,1,10) d FROM activity_events
        ORDER BY d DESC LIMIT 400`
    )
    .all()
    .map((r) => r.d);
  if (!days.length) return 0;
  const set = new Set(days);
  const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // A streak may still be alive if today just has no activity yet.
  if (!set.has(ymd(cur))) cur.setDate(cur.getDate() - 1);
  let n = 0;
  while (set.has(ymd(cur))) { n++; cur.setDate(cur.getDate() - 1); }
  return n;
}

/**
 * Per-day SATURATED output for [fromYmd, toYmd] inclusive, zero-filled on idle
 * days. daySaturate applies within-day diminishing returns so a burst of trivial
 * tasks can't move the baseline. This series feeds the momentum EWMAs — the
 * additive weekly snapshots deliberately do NOT saturate.
 */
export function dailySeries(fromYmd, toYmd) {
  const end = parseLocal(toYmd); end.setDate(end.getDate() + 1);
  const rows = db
    .prepare(
      `SELECT occurred_at, weight, duration_minutes FROM activity_events
        WHERE occurred_at >= ? AND occurred_at < ?`
    )
    .all(`${fromYmd} 00:00:00`, `${ymd(end)} 00:00:00`);
  const raw = new Map();
  for (const r of rows) {
    const day = String(r.occurred_at).slice(0, 10);
    raw.set(day, (raw.get(day) || 0) + outputOf(r));
  }
  const out = [];
  const cur = parseLocal(fromYmd);
  for (let guard = 0; ymd(cur) <= toYmd && guard < 4000; guard++) {
    out.push({ day: ymd(cur), score: Math.round(daySaturate(raw.get(ymd(cur)) || 0) * 1000) / 1000 });
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/**
 * The home-page pulse: a bounded, self-relative Momentum Index (0–100, 50 = your
 * own baseline) from a fast "acute" load vs a slow "chronic" one. Fluid by
 * construction — the baseline breathes with you and one big day nudges, never
 * detonates. Weekly totals ride along for Insights parity.
 */
export function summary(now = new Date()) {
  const to = ymd(now);
  const from = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (SERIES_DAYS - 1)));
  const series = dailySeries(from, to);
  const scores = series.map((d) => d.score);
  const totalOutput = scores.reduce((a, b) => a + b, 0);
  const activeDays = scores.filter((v) => v > 0).length;

  // Additive week totals — kept for Insights parity and the payload tests.
  const wb = periodBounds('week', now);
  const lwb = periodBounds('week', parseLocal(shiftPeriod('week', wb.start, -1).start));
  const thisWeekScore = scoreBetween(wb.startDT, wb.endDT);
  const lastWeekScore = scoreBetween(lwb.startDT, lwb.endDT);
  const streak_days = streakDays(now);

  if (totalOutput <= 0) {
    return {
      status: 'no_data', index: null, label: null, momentum: 0, acute: 0, chronic: 0,
      streak_days, spark: [], this_week_score: thisWeekScore,
      last_week_score: lastWeekScore, top_source: null,
    };
  }

  const acute = ewma(scores, ACUTE_HL);
  const chronic = ewma(scores, CHRONIC_HL);
  const { index, momentum, label } = momentumIndex(acute, chronic);
  const status = activeDays < NEW_BASELINE_MIN_DAYS ? 'new_baseline' : 'ok';
  const spark = ewma(scores, ACUTE_HL, { trace: true }).slice(-21);

  // Top contributing source this week (raw impact ranking; optional for the UI).
  const top = db
    .prepare(
      `SELECT source, ROUND(SUM(weight), 3) score, COUNT(*) n FROM activity_events
        WHERE occurred_at >= ? AND occurred_at < ? GROUP BY source ORDER BY score DESC LIMIT 1`
    )
    .get(wb.startDT, wb.endDT) || null;

  return {
    status, index, label, momentum,
    acute: Math.round(acute * 100) / 100,
    chronic: Math.round(chronic * 100) / 100,
    streak_days,
    spark,
    this_week_score: thisWeekScore,
    last_week_score: lastWeekScore,
    top_source: top,
  };
}

// ---- trends & breakdown ---------------------------------------------------

export function trends(periodType, limit = 12, now = new Date()) {
  const current = periodBounds(periodType, now);
  const out = [];
  for (let i = limit - 1; i >= 0; i--) {
    const p = shiftPeriod(periodType, current.start, -i);
    let snap = db
      .prepare('SELECT * FROM productivity_snapshots WHERE period_type=? AND period_start=?')
      .get(periodType, p.start);
    if (!snap) snap = computeSnapshot(periodType, parseLocal(p.start));
    out.push({
      period_start: snap.period_start,
      period_end: snap.period_end,
      score: snap.score,
      event_count: snap.event_count,
      current: p.start === current.start,
    });
  }
  return out;
}

export function breakdown(periodType, startYmd, now = new Date()) {
  const anchor = startYmd ? parseLocal(startYmd) : now;
  const b = periodBounds(periodType, anchor);
  const rows = db
    .prepare(
      `SELECT source, event_type, project_id, weight, duration_minutes
         FROM activity_events WHERE occurred_at >= ? AND occurred_at < ?`
    )
    .all(b.startDT, b.endDT);

  const bySource = {};
  const byProject = {};
  let minutes = 0;
  for (const r of rows) {
    const s = (bySource[r.source] ||= { score: 0, count: 0 });
    s.score = Math.round((s.score + scoreEvents([r])) * 1000) / 1000;
    s.count++;
    minutes += Number(r.duration_minutes) || 0;
    if (r.project_id) {
      const p = (byProject[r.project_id] ||= { score: 0, count: 0 });
      p.score = Math.round((p.score + scoreEvents([r])) * 1000) / 1000;
      p.count++;
    }
  }
  const names = Object.keys(byProject).length
    ? Object.fromEntries(
        db.prepare(`SELECT id, name FROM projects`).all().map((p) => [p.id, p.name])
      )
    : {};
  return {
    period: { type: periodType, start: b.start, end: b.end },
    score: scoreEvents(rows),
    event_count: rows.length,
    active_minutes: minutes,
    by_source: bySource,
    by_project: Object.entries(byProject).map(([id, v]) => ({
      project_id: Number(id), name: names[id] || `#${id}`, ...v,
    })),
  };
}
