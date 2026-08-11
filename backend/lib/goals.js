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
  'category', 'recurring', 'habit_id',
];

const CADENCES = ['weekly', 'monthly', 'yearly'];
const METRICS = ['count', 'minutes', 'currency', 'percent'];
const STATUSES = ['active', 'met', 'missed', 'archived'];
const CADENCE_PERIOD = { weekly: 'week', monthly: 'month', yearly: 'year' };

/**
 * Reject values the goal engine cannot act on.
 *
 * `createGoal` has always COERCED unknown cadence/metric to a default, but
 * `updateGoal` validated nothing at all, so a PATCH could store
 * `cadence: 'fortnightly'`, `metric_type: 'bananas'` or `status: 'vibing'`
 * verbatim. Each fails silently rather than loudly: a bad cadence rolls the
 * goal weekly regardless of what it claims, a bad metric breaks the displayed
 * unit, and a status outside the four known ones drops the goal out of
 * `refreshGoalStatuses` entirely — it then never advances, never rolls and
 * never completes, while still looking like a live goal on the page.
 *
 * Returns an error string, or null.
 *
 * `only` scopes the single-field checks to the keys actually being written.
 * That matters for a validator retrofitted onto live data: checking a MERGED
 * row would mean one pre-existing bad value locked the goal against every
 * future edit, including the edit that would fix it. Cross-field rules (the
 * period window) still read merged values, because that is the only way they
 * mean anything.
 */
export function validateGoal(g = {}, { only = null } = {}) {
  const checks = (k) => !only || only.has(k);

  if (checks('cadence') && g.cadence != null && !CADENCES.includes(g.cadence)) {
    return `cadence must be one of ${CADENCES.join(', ')}`;
  }
  if (checks('metric_type') && g.metric_type != null && !METRICS.includes(g.metric_type)) {
    return `metric_type must be one of ${METRICS.join(', ')}`;
  }
  if (checks('status') && g.status != null && !STATUSES.includes(g.status)) {
    return `status must be one of ${STATUSES.join(', ')}`;
  }
  // An absent target is fine (it defaults to 1); a PRESENT one that isn't a
  // positive number is not — `Number('abc') || 1` used to turn a typo into a
  // target of 1, i.e. a goal that is already met the moment it exists.
  if (checks('target_value') && g.target_value != null && g.target_value !== '') {
    const t = Number(g.target_value);
    if (!Number.isFinite(t)) return `target_value "${g.target_value}" is not a number`;
    if (t <= 0) return 'target_value must be greater than zero';
  }
  if (g.period_start && g.period_end && g.period_end < g.period_start) {
    return `period end ${g.period_end} is before period start ${g.period_start}`;
  }
  // A habit_id pointing at nothing is the worst kind of wrong here: the goal
  // looks attached, but entity_ids matches no event, so the bar sits at zero
  // forever with no indication why.
  if (checks('habit_id') && g.habit_id != null && g.habit_id !== '') {
    const h = Number(g.habit_id);
    if (!Number.isInteger(h) || h <= 0) return `habit_id "${g.habit_id}" is not a habit id`;
    if (!db.prepare('SELECT 1 FROM habits WHERE id = ?').get(h)) return `no habit with id ${h}`;
  }
  return null;
}

// Whitelist + light normalization shared by create and update: '' → null so a
// cleared field blanks its column, and a structured source_filter is JSON-encoded
// for storage (the column is TEXT).
export function goalBody(input = {}) {
  const out = {};
  for (const f of GOAL_FIELDS) if (f in input) out[f] = input[f] === '' ? null : input[f];
  if (out.source_filter && typeof out.source_filter !== 'string') {
    out.source_filter = JSON.stringify(out.source_filter);
  }
  // A habit-fed goal DERIVES its source_filter instead of trusting the caller's.
  // The two describe the same thing and must never disagree — a goal that says
  // "fed by habit 3" while filtering on habit 7's events is unfixable from the
  // UI, since only one of the pair is visible there.
  if ('habit_id' in out) {
    out.habit_id = out.habit_id == null ? null : Number(out.habit_id);
    out.source_filter = out.habit_id
      ? JSON.stringify({ event_types: ['habit.checked'], entity_ids: [out.habit_id] })
      : JSON.stringify({ sources: ['manual'] }); // detached → back to you-log-it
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
  const invalid = validateGoal(g);
  if (invalid) return { error: invalid };
  g.cadence = CADENCES.includes(g.cadence) ? g.cadence : 'weekly';
  g.metric_type = METRICS.includes(g.metric_type) ? g.metric_type : 'count';
  g.target_value = g.target_value == null ? 1 : Number(g.target_value);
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
  // Single-field rules apply to what this patch WRITES; the period window is
  // checked against the merged row, since a body moving only `period_end` has
  // to be compared with the `period_start` already stored.
  const invalid = validateGoal({ ...cur, ...g }, { only: new Set(Object.keys(g)) });
  if (invalid) return { error: invalid };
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
