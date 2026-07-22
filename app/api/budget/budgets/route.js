import { db } from '@/backend/db';
import { json, err, q, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  // NOTE: month is used undefended, exactly as Express did. With no ?month=,
  // node:sqlite throws on the undefined bind and this 500s. That is a
  // PRE-EXISTING bug (the UI always sends ?month= — Budget.jsx:19-21), and it
  // is reproduced rather than fixed here so the parity gate stays honest.
  // It is pinned in api-surface.js as budget.budgets.no-month and tracked as a
  // separate change that must fix BOTH stacks at once.
  const { month } = q(req);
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
