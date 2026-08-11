import { db } from '@/backend/db';
import { monthStr } from '@/backend/lib/dates';
import { json, err, q, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  // Defaults to the current month. Omitting ?month= used to 500 — node:sqlite
  // throws on an undefined bind — and that was deliberately left in place while
  // the Express and Next stacks were diffed response-for-response, on the
  // condition that any fix land on BOTH. Express is gone, so it lands here.
  const month = q(req).month || monthStr();
  const rows = db
    .prepare(
      `SELECT b.id, b.category, b.month, b.limit_amount,
              COALESCE(t.spent,0) AS spent
         FROM budgets b
         LEFT JOIN (
           SELECT category, SUM(amount) spent FROM transactions
            WHERE type='expense' AND substr(date,1,7)=? GROUP BY category
         ) t ON t.category=b.category
        WHERE b.month=? ORDER BY b.category`
    )
    .all(month, month)
    .map((r) => ({ ...r, pct: r.limit_amount ? Math.round((r.spent / r.limit_amount) * 100) : 0 }));
  return json(rows);
}

export async function POST(req) {
  const { category, month, limit_amount } = await body(req);
  if (!category || !month) return err('category and month required');
  db.prepare(
    `INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)
     ON CONFLICT(category, month) DO UPDATE SET limit_amount=excluded.limit_amount`
  ).run(category, month, Number(limit_amount) || 0);
  return json({ ok: true }, { status: 201 });
}
