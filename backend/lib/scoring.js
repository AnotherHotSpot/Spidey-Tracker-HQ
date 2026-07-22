// Productivity scoring — THE one place to tune what counts and how much.
// Pure functions only (no DB, no clock reads except via arguments) so every
// edge case is unit-testable.
//
// All date/time strings are LOCAL time ('YYYY-MM-DD' / 'YYYY-MM-DD HH:MM:SS'),
// matching the repo-wide convention. Weeks start MONDAY.

import { pad } from './dates.js';

// ---- the model — tune productivity output here -------------------------
//
// An event's output = IMPACT (how much it moves your life forward) × EFFORT
// (how much you put in, with diminishing returns). One transparent ladder —
// no second "source multiplier" layer — so a stored weight IS the impact.

// IMPACT ladder: base output per event type. task.completed scales by priority.
// Ordered loosely high→low so the intent reads at a glance.
export const IMPACT = {
  'project.shipped': 5.0,               // finishing something real — the top of the ladder
  'goal.met': 4.0,                      // a goal crossed the line
  'task.completed': { high: 2.0, med: 1.0, low: 0.5 }, // deadline/priority = impact
  'class.attended': 1.2,                // showing up to learn
  'medical.appointment_attended': 1.0,  // taking care of yourself counts
  'project.created': 1.0,               // starting matters, but execution matters more
  'budget.under_target': 1.0,           // an actual financial win
  'event.attended': 0.8,
  'goal.progress': 0.5,                 // a manual "did it" check-in
  'habit.checked': 0.4,                 // small, but consistency compounds
  'budget.entry_logged': 0.3,           // admin/logging
  'budget.csv_imported': 0.3,
};
const DEFAULT_IMPACT = 1.0;

// EFFORT: a longer session is worth more, but sub-linearly — time is never a raw
// multiplier. concave (log), so 45 min ≈ 1.42×, 90 min ≈ 1.66×, 5 min ≈ 1.06×,
// and 0/unknown minutes → 1.0 (no bonus). Grounded in diminishing marginal output.
export const EFFORT_ALPHA = 0.6;
export const EFFORT_T = 45; // minutes — the "one solid block" scale
export function effortFactor(minutes) {
  const m = Number(minutes) || 0;
  return m > 0 ? 1 + EFFORT_ALPHA * Math.log1p(m / EFFORT_T) : 1;
}

// WITHIN-DAY diminishing returns (anti-gaming): a day's raw output is passed
// through a concave curve so the 10th trivial task adds less than the 1st.
// Used only by the momentum series (weekly snapshots stay additive).
export const SAT_K = 6;
export function daySaturate(x) {
  const v = Number(x) || 0;
  return v > 0 ? SAT_K * Math.log1p(v / SAT_K) : 0;
}

// Base impact of one event (before effort). metadata.priority scales tasks.
export function weightFor(eventType, metadata = {}) {
  const w = IMPACT[eventType];
  if (w == null) return DEFAULT_IMPACT;
  if (typeof w === 'number') return w;
  return w[metadata.priority] ?? w.med ?? DEFAULT_IMPACT;
}

/** One event's genuine output: stored impact weight × effort factor. */
export function outputOf(row) {
  return (Number(row.weight) || 0) * effortFactor(row.duration_minutes);
}

/** Σ output over rows. Rows carry {weight, duration_minutes}. */
export function scoreEvents(rows) {
  let s = 0;
  for (const r of rows) s += outputOf(r);
  return Math.round(s * 1000) / 1000; // kill float noise so recompute is deterministic
}

// ---- period math (local, Monday weeks) --------------------------------

export function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function dt(d) {
  return `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export function parseLocal(s) {
  const [date, time] = String(s).split(/[ T]/);
  const [y, m, d] = date.split('-').map(Number);
  const [hh = 0, mm = 0, ss = 0] = (time || '').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, ss);
}

/** Monday 00:00 of the week containing `d` (Date in, Date out). */
export function weekStart(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Mon=0 back-shift
  return x;
}

/** {start, end} date strings (inclusive) for the period containing `anchor`. */
export function periodRange(periodType, anchor) {
  const a = anchor instanceof Date ? anchor : parseLocal(anchor);
  if (periodType === 'week') {
    const s = weekStart(a);
    const e = new Date(s); e.setDate(e.getDate() + 6);
    return { start: ymd(s), end: ymd(e) };
  }
  if (periodType === 'month') {
    return {
      start: ymd(new Date(a.getFullYear(), a.getMonth(), 1)),
      end: ymd(new Date(a.getFullYear(), a.getMonth() + 1, 0)),
    };
  }
  return { start: `${a.getFullYear()}-01-01`, end: `${a.getFullYear()}-12-31` };
}

/** Step a period start back/forward by n periods. */
export function shiftPeriod(periodType, startYmd, n) {
  const s = parseLocal(startYmd);
  if (periodType === 'week') s.setDate(s.getDate() + 7 * n);
  else if (periodType === 'month') s.setMonth(s.getMonth() + n);
  else s.setFullYear(s.getFullYear() + n);
  return periodRange(periodType, s);
}

/** Datetime bounds [startDT, endDT) for querying occurred_at within a period. */
export function periodBounds(periodType, anchor) {
  const { start, end } = periodRange(periodType, anchor);
  const e = parseLocal(end); e.setDate(e.getDate() + 1);
  return { startDT: `${start} 00:00:00`, endDT: `${ymd(e)} 00:00:00`, start, end };
}

/**
 * Like-for-like pace windows: this week Mon 00:00 → now, and last week
 * Mon 00:00 → same weekday/time offset. Returns [thisWin, lastWin] as
 * {startDT, endDT} half-open intervals.
 */
export function paceWindows(now) {
  const n = now instanceof Date ? now : parseLocal(now);
  const thisMon = weekStart(n);
  const lastMon = new Date(thisMon); lastMon.setDate(lastMon.getDate() - 7);
  const offsetMs = n.getTime() - thisMon.getTime();
  const lastCut = new Date(lastMon.getTime() + offsetMs);
  return [
    { startDT: dt(thisMon), endDT: dt(n) },
    { startDT: dt(lastMon), endDT: dt(lastCut) },
  ];
}

// ---- momentum — the fluid, self-relative headline -----------------------
//
// A dual-EWMA "acute vs chronic" read, borrowed from sports-science training-
// load monitoring: a fast-decaying signal (how you're going right now) against
// a slow-decaying baseline (your normal), mapped to a bounded 0–100 index where
// 50 = exactly at your own baseline. It cannot explode (the old week-over-week
// ratio hit +1087% on a near-zero denominator) and it cannot clip a tile.

export const ACUTE_HL = 5;         // days — "right now"
export const CHRONIC_HL = 21;      // days — "your baseline"
export const MOMENTUM_PRIOR = 1.0; // additive-smoothing pseudocount: a near-zero
                                   //   baseline can never blow the ratio up
export const MOMENTUM_SPREAD = 0.5; // logistic spread; smaller ⇒ index leaves 50 faster
export const SERIES_DAYS = 56;     // trailing window that warms the chronic EWMA

/**
 * Exponentially weighted moving average over a chronological daily series.
 * `alpha` comes from a half-life in days. Both EWMAs seed to the window mean so
 * a cold start reads as "at baseline" (index ~50), not a false ramp. Pass
 * `trace: true` for the whole smoothed curve (the sparkline); default returns
 * just the most-recent value.
 */
export function ewma(series, halfLife, { trace = false } = {}) {
  const alpha = 1 - Math.pow(2, -1 / halfLife);
  const seed = series.length ? series.reduce((a, b) => a + b, 0) / series.length : 0;
  let e = seed;
  const out = [];
  for (const v of series) {
    e = alpha * (Number(v) || 0) + (1 - alpha) * e;
    if (trace) out.push(Math.round(e * 1000) / 1000);
  }
  return trace ? out : e;
}

export function labelFor(index, acute = 1) {
  if (acute <= 0.05) return 'Resting';   // nothing recent, regardless of ratio
  if (index >= 80) return 'Peaking';
  if (index >= 62) return 'Building';
  if (index >= 45) return 'Steady';
  if (index >= 30) return 'Cooling';
  return 'Resting';
}

/**
 * Bounded, self-relative momentum from acute vs chronic load.
 *   index 50  = at your baseline; >50 trending up, <50 down (always 0..100)
 *   momentum  = ln(ratio), symmetric (a doubling is +0.69, a halving −0.69)
 * The +MOMENTUM_PRIOR on both sides is the principled fix for the old
 * small-denominator explosion — it can never divide by ~zero.
 */
export function momentumIndex(acute, chronic) {
  const a = Math.max(0, Number(acute) || 0);
  const c = Math.max(0, Number(chronic) || 0);
  const m = Math.log((a + MOMENTUM_PRIOR) / (c + MOMENTUM_PRIOR));
  const index = Math.round(100 / (1 + Math.exp(-m / MOMENTUM_SPREAD)));
  return { index, momentum: Math.round(m * 1000) / 1000, label: labelFor(index, a) };
}
