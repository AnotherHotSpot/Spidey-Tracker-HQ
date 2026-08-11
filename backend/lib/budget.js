// Budget business logic.
//
// Extracted from backend/routes/budget.js during the Next.js migration:
// backend/os/agent/tools.js imports insertTx and checkBudgetAlert so the
// agent's log_expense tool and the API share ONE insert + alert code path.
// That import cannot point at an Express router once the routers are gone.
import { db } from '../db.js';
import { addNotification } from './notify.js';

const fmt = (n) => `$${Number(n).toFixed(2)}`;

/**
 * Notify when a transaction pushes a category across 80% / 100% of budget.
 * Shared by the API and the HQ/OS agent's log_expense tool — one alert path.
 */
export function checkBudgetAlert(tx) {
  if (tx.type !== 'expense') return;
  const month = tx.date.slice(0, 7);
  const b = db
    .prepare('SELECT * FROM budgets WHERE category = ? AND month = ?')
    .get(tx.category, month);
  if (!b || !b.limit_amount) return;
  const spent = db
    .prepare(
      `SELECT COALESCE(SUM(amount),0) s FROM transactions
        WHERE type='expense' AND category=? AND substr(date,1,7)=?`
    )
    .get(tx.category, month).s;
  const prev = spent - Number(tx.amount);
  const limit = b.limit_amount;
  if (prev < limit && spent >= limit) {
    addNotification({
      kind: 'budget',
      title: `Over budget: ${tx.category}`,
      body: `${fmt(spent)} of ${fmt(limit)} this month`,
    });
  } else if (prev < limit * 0.8 && spent >= limit * 0.8) {
    addNotification({
      kind: 'budget',
      title: `${tx.category} at ${Math.round((spent / limit) * 100)}% of budget`,
      body: `${fmt(spent)} of ${fmt(limit)}`,
      desktop: false,
    });
  }
}

/**
 * Reject a transaction the ledger cannot represent honestly.
 * `insertTx` coerces with `Math.abs(Number(x)) || 0`, so before this existed a
 * non-numeric amount was stored as a silent $0 row and a typo'd date became a
 * transaction that belonged to no month. Returns an error string, or null.
 */
export function validateTx(t = {}) {
  if (!t.date || !/^\d{4}-\d{2}-\d{2}/.test(String(t.date))) {
    return 'date must be YYYY-MM-DD';
  }
  const amount = Number(t.amount);
  if (!Number.isFinite(amount)) return `amount "${t.amount}" is not a number`;
  if (Math.abs(amount) === 0) return 'amount must not be zero';
  if (t.type != null && !['income', 'expense'].includes(t.type)) {
    return 'type must be income or expense';
  }
  return null;
}

/** Insert a transaction. Shared by the API and the agent's log_expense tool. */
export function insertTx(t) {
  return db
    .prepare('INSERT INTO transactions (date, amount, type, category, note) VALUES (?,?,?,?,?)')
    .run(
      t.date,
      Math.abs(Number(t.amount)) || 0,
      t.type === 'income' ? 'income' : 'expense',
      t.category || 'Uncategorized',
      t.note || null
    ).lastInsertRowid;
}

export const getTx = (id) => db.prepare('SELECT * FROM transactions WHERE id=?').get(id);
