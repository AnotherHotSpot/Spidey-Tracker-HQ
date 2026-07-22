// Shared by the productivity route handlers.
// Goal create/update normalization now lives in backend/lib/goals.js so the
// HTTP routes and the Jarvis agent tools share one code path — import
// { createGoal, updateGoal, goalBody } from there.
const PERIODS = new Set(['week', 'month', 'year']);

export const periodOf = (p) => (PERIODS.has(p) ? p : 'week');

export const STALE_DAYS = 14;
