import { db } from '@/backend/db';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// --- Monthly summary -------------------------------------------------
export async function GET(req) {
  // Same pre-existing undefined-month 500 as /api/budget/budgets — reproduced,
  // not fixed. See the note there.
  const { month } = q(req);
  const income = db
    .prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='income' AND substr(date,1,7)=?`)
    .get(month).s;
  const spent = db
    .prepare(`SELECT COALESCE(SUM(amount),0) s FROM transactions WHERE type='expense' AND substr(date,1,7)=?`)
    .get(month).s;
  const byCategory = db
    .prepare(
      `SELECT category, SUM(amount) spent FROM transactions
        WHERE type='expense' AND substr(date,1,7)=? GROUP BY category ORDER BY spent DESC`
    )
    .all(month);
  return json({ month, income, spent, net: income - spent, byCategory });
}
