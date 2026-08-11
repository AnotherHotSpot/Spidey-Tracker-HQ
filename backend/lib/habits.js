// Habit streak logic.
//
// Lives here rather than beside the route (it was app/api/habits/_streak.js)
// for the same reason tasks.js and budget.js do: business logic belongs in
// backend/lib, and — concretely — a module under app/api/ imports through the
// `@/` alias, which plain `node --test` cannot resolve, so it could not be
// unit-tested at all.
import { db } from '../db.js';
import { dateStr, addDays } from './dates.js';

// Prepared lazily and then reused. It used to be re-prepared on EVERY lookup,
// and `streak()` calls it once per day walked — a 200-day streak meant 200
// prepare() calls, per habit, on every list render.
let stmt = null;
const hasLogStmt = () => (stmt ??= db.prepare(
  'SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ? AND done = 1'
));

export const hasLog = (habitId, date) => hasLogStmt().get(habitId, date);

/** Consecutive logged days ending today (or yesterday, if today is not in yet). */
export function streak(habitId) {
  let s = 0;
  let d = dateStr();
  // If today isn't logged yet, the streak still counts prior days.
  if (!hasLog(habitId, d)) d = addDays(d, -1);
  while (hasLog(habitId, d)) {
    s++;
    d = addDays(d, -1);
  }
  return s;
}

// The Habits card needs the same notion of "best streak" — one implementation,
// re-exported so both sides import it from somewhere sensible.
export { bestStreak } from '../../lib/streak.js';
