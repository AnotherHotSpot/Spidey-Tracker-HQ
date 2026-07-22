// Shared by the habits route handlers.
import { db } from '@/backend/db';
import { dateStr, addDays } from '@/backend/lib/dates';

const hasLogStmt = () =>
  db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ? AND done = 1');

export const hasLog = (habitId, date) => hasLogStmt().get(habitId, date);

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
