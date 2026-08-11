// Budget: transaction validation, the alert thresholds, and money formatting.
//
// `insertTx` coerces with `Math.abs(Number(x)) || 0`, which is forgiving in
// exactly the wrong way — junk became a silent $0 row in a money ledger. The
// alert path is shared with the agent's log_expense tool, so a bug here fires
// (or fails to fire) in two places at once.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { money } from '../../lib/format.js';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-budget-'));
process.env.HQ_DB = path.join(dir, 'budget.db');

let db, B;

before(async () => {
  ({ db } = await import('../db.js'));
  B = await import('../lib/budget.js');
});

beforeEach(() => {
  db.exec('DELETE FROM transactions');
  db.exec('DELETE FROM budgets');
  db.exec("DELETE FROM notifications WHERE kind = 'budget'");
});

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

const alerts = () => db.prepare("SELECT * FROM notifications WHERE kind='budget' ORDER BY id").all();
const spend = (amount, category = 'Food', date = '2026-08-10') => {
  const id = B.insertTx({ date, amount, type: 'expense', category });
  B.checkBudgetAlert(B.getTx(id));
  return id;
};

// ---- validation ----------------------------------------------------------

test('a normal transaction validates', () => {
  assert.equal(B.validateTx({ date: '2026-08-10', amount: 12.5, type: 'expense' }), null);
  assert.equal(B.validateTx({ date: '2026-08-10', amount: '12.50' }), null);
});

test('a non-numeric amount is rejected rather than stored as $0', () => {
  assert.match(B.validateTx({ date: '2026-08-10', amount: 'abc' }), /not a number/);
});

test('a zero amount is rejected', () => {
  assert.match(B.validateTx({ date: '2026-08-10', amount: 0 }), /must not be zero/);
  assert.match(B.validateTx({ date: '2026-08-10', amount: '0.00' }), /must not be zero/);
});

test('a malformed date is rejected — it would belong to no month', () => {
  // Every budget query buckets by substr(date,1,7); junk here is invisible
  // in every view while still counting in totals.
  assert.match(B.validateTx({ date: 'yesterday', amount: 5 }), /YYYY-MM-DD/);
  assert.match(B.validateTx({ date: '', amount: 5 }), /YYYY-MM-DD/);
});

test('an unknown type is rejected', () => {
  assert.match(B.validateTx({ date: '2026-08-10', amount: 5, type: 'refund' }), /income or expense/);
});

test('insertTx stores the amount unsigned and defaults the category', () => {
  const id = B.insertTx({ date: '2026-08-10', amount: -30, type: 'expense' });
  const row = B.getTx(id);
  assert.equal(row.amount, 30, 'sign lives in `type`, not in the number');
  assert.equal(row.category, 'Uncategorized');
});

// ---- budget alerts -------------------------------------------------------

test('no alert fires when there is no budget for the category', () => {
  spend(500);
  assert.equal(alerts().length, 0);
});

test('crossing 80% warns once, and only on the crossing transaction', () => {
  db.prepare('INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)').run('Food', '2026-08', 100);
  spend(50);
  assert.equal(alerts().length, 0, '50% is quiet');
  spend(35); // 85%
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].title, /85% of budget/);
  spend(1); // 86% — already warned, must not warn again
  assert.equal(alerts().length, 1, 'the threshold fires on the crossing only');
});

test('crossing 100% reports going over budget', () => {
  db.prepare('INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)').run('Food', '2026-08', 100);
  spend(120);
  const a = alerts();
  assert.equal(a.length, 1);
  assert.match(a[0].title, /Over budget: Food/);
});

test('income never triggers a budget alert', () => {
  db.prepare('INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)').run('Food', '2026-08', 10);
  const id = B.insertTx({ date: '2026-08-10', amount: 5000, type: 'income', category: 'Food' });
  B.checkBudgetAlert(B.getTx(id));
  assert.equal(alerts().length, 0);
});

test('a budget is scoped to its own month', () => {
  db.prepare('INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)').run('Food', '2026-08', 100);
  spend(500, 'Food', '2026-09-10'); // September has no Food budget
  assert.equal(alerts().length, 0);
});

// ---- display -------------------------------------------------------------

test('money puts the minus sign before the currency symbol', () => {
  // The Budget "Net" tile is explicitly styled for negatives and rendered
  // "$-12.50" every time you overspent.
  assert.equal(money(-12.5), '-$12.50');
  assert.equal(money(12.5), '$12.50');
  assert.equal(money(0), '$0.00');
});

test('money never renders the literal $NaN', () => {
  for (const bad of [undefined, null, '', 'abc', NaN, Infinity]) {
    assert.equal(money(bad), '$0.00', `money(${String(bad)})`);
  }
});
