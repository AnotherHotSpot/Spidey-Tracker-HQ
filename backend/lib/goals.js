// Goal create/update business logic — the ONE code path shared by the
// productivity HTTP routes (app/api/productivity/goals/*) and the Jarvis agent
// tools (backend/os/agent/tools.js). Normalization lives here so the Insights
// UI and voice/text agent can never drift on how a goal is built or patched.
import { db } from '../db.js';
import { goalView } from './productivity.js';
import { periodRange, ymd, dt } from './scoring.js';
import { recordActivity, refreshGoalStatuses } from './activity.js';

// Columns a caller may set. Anything else in the input is ignored (never a raw
// column write). Mirrors the goals table in backend/db.js. `milestone_pct` is
// system-managed (see refreshGoalStatuses), so it is deliberately NOT settable.
export const GOAL_FIELDS = [
  'title', 'description', 'cadence', 'metric_type', 'target_value',
  'source_filter', 'project_id', 'period_start', 'period_end', 'status',
  'category', 'recurring',
];

const CADENCES = ['weekly', 'monthly', 'yearly'];
const METRICS = ['count', 'minutes', 'currency', 'percent'];
const CADENCE_PERIOD = { weekly: 'week', monthly: 'month', yearly: 'year' };

// Whitelist + light normalization shared by create and update: '' → null so a
// cleared field blanks its column, and a structured source_filter is JSON-encoded
// for storage (the column is TEXT).
export function goalBody(input = {}) {
  const out = {};
  for (const f of GOAL_FIELDS) if (f in input) out[f] = input[f] === '' ? null : input[f];
  if (out.source_filter && typeof out.source_filter !== 'string') {
    out.source_filter = JSON.stringify(out.source_filter);
  }
  if ('recurring' in out) out.recurring = out.recurring ? 1 : 0; // TEXT/bool → 0|1
  return out;
}

/**
 * Create a goal. Defaults cadence/metric/target, and fills the period window
 * from the cadence when the caller doesn't pin explicit dates. Returns the
 * computed goalView, or { error } when the title is missing.
 */
export function createGoal(input) {
  const g = goalBody(input);
  if (!g.title) return { error: 'title required' };
  g.cadence = CADENCES.includes(g.cadence) ? g.cadence : 'weekly';
  g.metric_type = METRICS.includes(g.metric_type) ? g.metric_type : 'count';
  g.target_value = Number(g.target_value) || 1;
  if (!g.period_start || !g.period_end) {
    const r = periodRange(CADENCE_PERIOD[g.cadence], new Date());
    g.period_start = g.period_start || r.start;
    g.period_end = g.period_end || r.end;
  }
  const cols = Object.keys(g);
  const id = db
    .prepare(`INSERT INTO goals (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => g[k])).lastInsertRowid;
  return goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(id));
}

/**
 * Patch an existing goal — only the whitelisted fields present in `patch`
 * change. Returns the updated goalView, or { error } when the id is unknown.
 */
export function updateGoal(id, patch) {
  const cur = db.prepare('SELECT * FROM goals WHERE id = ?').get(id);
  if (!cur) return { error: `No goal with id ${id}.` };
  const g = goalBody(patch);
  const cols = Object.keys(g);
  if (cols.length) {
    db.prepare(`UPDATE goals SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...cols.map((k) => g[k]), id);
  }
  return goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(id));
}

/**
 * Log a manual progress point of an arbitrary AMOUNT toward a goal — the path
 * behind the +N buttons on the Goals page and the log_goal_progress agent tool.
 * Distinct from the daily ✓ check-in (one-per-day, value 1); these accumulate,
 * so each is repeatable (no dedupe) and undone individually by event id.
 *
 *   mode 'add' (default) — a delta the engine SUMS: count / minutes / currency.
 *   mode 'set'           — an absolute value, ONLY valid for percent goals,
 *                          where goalProgress reads the latest point, not a sum.
 *
 * Returns { goal: <goalView>, event_id } or { error }.
 */
export function logProgress(id, { amount, mode = 'add', date, note } = {}) {
  const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(id);
  if (!g) return { error: `No goal with id ${id}.` };
  const value = Number(amount);
  if (!Number.isFinite(value)) return { error: 'amount must be a number' };
  if (mode === 'set' && g.metric_type !== 'percent') {
    return { error: "‘set’ mode is only for percent goals; use ‘add’ for count/minutes/currency." };
  }
  const today = ymd(new Date());
  const day = date || today;
  const row = recordActivity({
    source: 'manual',
    event_type: 'goal.progress',
    entity_id: g.id,
    goal_id: g.id,
    project_id: g.project_id || null,
    occurred_at: day === today ? dt(new Date()) : `${day} 12:00:00`,
    dedupe_key: null, // repeatable — multiple logs in a day accumulate
    metadata: { value, mode, title: g.title, date: day, ...(note ? { note } : {}) },
  });
  refreshGoalStatuses();
  return {
    goal: goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id)),
    event_id: row?.id ?? null,
  };
}
