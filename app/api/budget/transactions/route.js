import { db } from '@/backend/db';
import { insertTx, checkBudgetAlert, getTx, validateTx } from '@/backend/lib/budget';
import { recordActivity } from '@/backend/lib/activity';
import { json, err, q, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const { month } = q(req);
  const rows = month
    ? db.prepare('SELECT * FROM transactions WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC').all(month)
    : db.prepare('SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT 500').all();
  return json(rows);
}

export async function POST(req) {
  const t = await body(req);
  if (!t.date || t.amount == null) return err('date and amount required');
  const invalid = validateTx(t);
  if (invalid) return err(invalid);
  const id = insertTx(t);
  const row = getTx(id);
  checkBudgetAlert(row);
  // Logging a transaction is a small habit win (auto-logged, idempotent).
  recordActivity({
    source: 'budget',
    event_type: 'budget.entry_logged',
    entity_id: id,
    metadata: { amount: row.amount, category: row.category, type: row.type },
  });
  return json(row, { status: 201 });
}
