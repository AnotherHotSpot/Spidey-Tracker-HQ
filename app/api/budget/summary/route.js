import { db } from '@/backend/db';
import { monthStr } from '@/backend/lib/dates';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// --- Monthly summary -------------------------------------------------
export async function GET(req) {
  // Defaults to the current month. This used to 500 on a missing ?month=
  // (node:sqlite throws on an undefined bind); it was left that way on purpose
  // while the Express and Next stacks were being compared response-for-response
  // — "fix BOTH stacks at once" — and Express is long gone, so the condition
  // on that deferral is satisfied.
  const month = q(req).month || monthStr();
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
