'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Bar } from '@/components/ui/bar';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { money, today } from '@/lib/format';
import Modal from '@/components/Modal';
import CsvImport from '@/components/CsvImport';

const blankTx = () => ({ date: today(), amount: '', type: 'expense', category: '', note: '' });

/** 'YYYY-MM' ± n months, without going through a Date that could shift a day. */
function stepMonth(m, n) {
  const [y, mo] = m.split('-').map(Number);
  const total = y * 12 + (mo - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export default function Budget() {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [summary, setSummary] = useState(null);
  const [budgets, setBudgets] = useState([]);
  const [txns, setTxns] = useState([]);
  const [form, setForm] = useState(blankTx());
  const [newBudget, setNewBudget] = useState({ category: '', limit_amount: '' });
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  // Sequence-gated: stepping quickly through months fires overlapping requests
  // and an older response landing last would show the wrong month's money.
  const seq = useRef(0);
  function load() {
    const mine = ++seq.current;
    const ok = (fn) => (d) => { if (mine === seq.current) fn(d); };
    Promise.all([
      api.get(`/budget/summary?month=${month}`).then(ok(setSummary)),
      api.get(`/budget/budgets?month=${month}`).then(ok(setBudgets)),
      api.get(`/budget/transactions?month=${month}`).then(ok(setTxns)),
    ])
      .then(() => { if (mine === seq.current) setErr(null); })
      // These were three bare .then()s: a failed fetch became an unhandled
      // rejection and the page kept showing the previous month's figures as if
      // they were this month's.
      .catch((e) => { if (mine === seq.current) setErr(e.message); });
  }
  useEffect(load, [month]);

  const categories = useMemo(() => {
    const s = new Set(budgets.map((b) => b.category));
    txns.forEach((t) => s.add(t.category));
    return [...s].filter(Boolean).sort();
  }, [budgets, txns]);

  // Spending in a category with no budget set. This is the single most useful
  // thing a budget page can tell you and it was nowhere on the screen: the
  // budgets card only ever listed categories that already had a limit.
  const unbudgeted = useMemo(() => {
    const budgeted = new Set(budgets.map((b) => b.category));
    return (summary?.byCategory ?? []).filter((c) => !budgeted.has(c.category));
  }, [summary, budgets]);

  async function run(fn) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { await fn(); load(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }

  function addTx() {
    const amount = Number(form.amount);
    // `insertTx` coerces with `Math.abs(Number(x)) || 0`, so a non-numeric or
    // zero amount used to be saved as a silent $0 row.
    if (!Number.isFinite(amount) || amount === 0) return setErr('Enter an amount.');
    if (!form.date) return setErr('Pick a date.');
    run(async () => {
      await api.post('/budget/transactions', { ...form, amount });
      setForm({ ...blankTx(), date: form.date, category: form.category });
    });
  }
  function delTx(t) {
    if (!confirm(`Delete this ${t.type}? ${money(t.amount)}${t.category ? ` · ${t.category}` : ''}${t.note ? ` · ${t.note}` : ''}`)) return;
    run(() => api.del(`/budget/transactions/${t.id}`));
  }
  function saveBudget(category, limit_amount) {
    run(async () => {
      await api.post('/budget/budgets', { category, month, limit_amount });
      setNewBudget({ category: '', limit_amount: '' });
    });
  }
  // DELETE /api/budget/budgets/:id has existed all along with no caller — a
  // mistyped category limit was permanent.
  function delBudget(b) {
    if (!confirm(`Remove the ${b.category} budget for ${month}? The transactions stay.`)) return;
    run(() => api.del(`/budget/budgets/${b.id}`));
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Budget</h1>
          <p className="page-sub">Manual entry · CSV import · monthly limits</p>
        </div>
        <div className="att-actions">
          {/* A bare month input meant clicking into a tiny native widget to
              move one month. Arrows are what you actually do. */}
          <Button variant="ghost" size="sm" onClick={() => setMonth(stepMonth(month, -1))} title="Previous month" aria-label="Previous month">‹</Button>
          <Input
            type="month"
            className="w-auto"
            aria-label="Month"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
          <Button variant="ghost" size="sm" onClick={() => setMonth(stepMonth(month, 1))} title="Next month" aria-label="Next month">›</Button>
          <Button variant="ghost" size="sm" onClick={() => setMonth(today().slice(0, 7))} title="Jump to this month">This month</Button>
          <Button variant="ghost" onClick={() => setImporting(true)}>Import CSV</Button>
        </div>
      </div>

      {err && <div className="form-err">{err}</div>}

      {summary && (
        <div className="summary-row">
          <Card className="stat-card">
            <span className="stat-label">Income</span>
            <span className="stat-val pos">{money(summary.income)}</span>
          </Card>
          <Card className="stat-card">
            <span className="stat-label">Spent</span>
            <span className="stat-val">{money(summary.spent)}</span>
          </Card>
          <Card className="stat-card">
            <span className="stat-label">Net</span>
            <span className={'stat-val ' + (summary.net >= 0 ? 'pos' : 'neg')}>{money(summary.net)}</span>
          </Card>
          <Card className="stat-card">
            <span className="stat-label">Top category</span>
            <span className="stat-val">{summary.byCategory[0]?.category || '—'}</span>
          </Card>
        </div>
      )}

      <div className="grid" style={{ marginTop: 16 }}>
        {/* Budgets ------------------------------------------------- */}
        <Card>
          <CardTitleEmber>Category budgets · {month}</CardTitleEmber>
          {budgets.length === 0 && <p className="empty">No budgets set for this month.</p>}
          {budgets.map((b) => (
            <div key={b.id} className="bar-row">
              <div className="bar-head">
                <span>{b.category}</span>
                <span className="muted">
                  {money(b.spent)} /
                  <input
                    className="inline-num"
                    type="number"
                    aria-label={`${b.category} monthly limit`}
                    defaultValue={b.limit_amount}
                    onBlur={(e) => Number(e.target.value) !== b.limit_amount && saveBudget(b.category, e.target.value)}
                  />
                  <span className={'pct' + (b.pct >= 100 ? ' over' : b.pct >= 80 ? ' warn' : '')}>{b.pct}%</span>
                  <button
                    className="bar-del"
                    onClick={() => delBudget(b)}
                    title={`Remove the ${b.category} budget`}
                    aria-label={`Remove the ${b.category} budget`}
                  >✕</button>
                </span>
              </div>
              <Bar pct={b.pct} />
            </div>
          ))}
          <div className="field-row" style={{ marginTop: 12 }}>
            <Input
              className="flex-1 min-w-0"
              placeholder="New category"
              list="cat-list"
              value={newBudget.category}
              onChange={(e) => setNewBudget({ ...newBudget, category: e.target.value })}
            />
            <Input
              className="flex-1 min-w-0"
              type="number"
              placeholder="Limit"
              value={newBudget.limit_amount}
              onChange={(e) => setNewBudget({ ...newBudget, limit_amount: e.target.value })}
            />
            <Button size="sm" disabled={busy || !newBudget.category.trim()} onClick={() => saveBudget(newBudget.category.trim(), newBudget.limit_amount)}
            >
              Set
            </Button>
          </div>

          {unbudgeted.length > 0 && (
            <div className="unbudgeted">
              <div className="unbudgeted-head">Spending with no budget</div>
              {unbudgeted.map((c) => (
                <div key={c.category} className="unbudgeted-row">
                  <span>{c.category || 'Uncategorized'}</span>
                  <span className="muted mono">{money(c.spent)}</span>
                  <button
                    className="pl-sort"
                    onClick={() => saveBudget(c.category, Math.ceil(c.spent))}
                    title={`Start a ${c.category} budget at ${money(Math.ceil(c.spent))}`}
                  >
                    + budget
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Add transaction ----------------------------------------- */}
        <Card>
          <CardTitleEmber>Add transaction</CardTitleEmber>
          <div className="form">
            <div className="field-row">
              <label className="field">
                <span>Date</span>
                <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
              </label>
              <label className="field">
                <span>Amount</span>
                <Input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </label>
              <label className="field">
                <span>Type</span>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="expense">Expense</SelectItem>
                    <SelectItem value="income">Income</SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Category</span>
                <Input list="cat-list" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
              </label>
              <label className="field">
                <span>Note</span>
                <Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </label>
            </div>
            <div className="form-actions">
              <span className="spacer" />
              <Button onClick={addTx} disabled={busy}>Add</Button>
            </div>
          </div>
        </Card>
      </div>

      {/* Transactions ------------------------------------------------ */}
      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber>Transactions · {txns.length}</CardTitleEmber>
        {txns.length === 0 ? (
          <p className="empty">No transactions this month.</p>
        ) : (
          <table className="tx-table">
            <thead>
              <tr>
                <th>Date</th><th>Category</th><th>Note</th><th className="right">Amount</th><th></th>
              </tr>
            </thead>
            <tbody>
              {txns.map((t) => (
                <tr key={t.id}>
                  <td className="mono">{t.date}</td>
                  <td>{t.category}</td>
                  <td className="muted">{t.note}</td>
                  <td className={'right mono ' + (t.type === 'income' ? 'pos' : '')}>
                    {t.type === 'income' ? '+' : '−'}{money(t.amount)}
                  </td>
                  <td className="right">
                    <Button variant="ghost" size="sm" aria-label={`Delete ${t.category || 'transaction'} ${money(t.amount)}`} onClick={() => delTx(t)}>✕</Button>
                  </td>
                </tr>
              ))}
            </tbody>
            {/* The table listed rows and never added them up — the one thing
                you look at a month of transactions to find out. */}
            <tfoot>
              <tr>
                <td colSpan={3} className="right muted">
                  {txns.filter((t) => t.type === 'expense').length} expense · {txns.filter((t) => t.type === 'income').length} income
                </td>
                <td className="right mono">
                  {money(txns.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0))}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        )}
      </Card>

      <datalist id="cat-list">
        {categories.map((c) => <option key={c} value={c} />)}
      </datalist>

      {importing && (
        <Modal title="Import transactions from CSV" onClose={() => setImporting(false)} wide>
          <CsvImport
            onDone={() => { setImporting(false); load(); }}
            onClose={() => setImporting(false)}
          />
        </Modal>
      )}
    </section>
  );
}
