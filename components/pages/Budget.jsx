'use client';

import { useEffect, useMemo, useState } from 'react';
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

export default function Budget() {
  const [month, setMonth] = useState(today().slice(0, 7));
  const [summary, setSummary] = useState(null);
  const [budgets, setBudgets] = useState([]);
  const [txns, setTxns] = useState([]);
  const [form, setForm] = useState(blankTx());
  const [newBudget, setNewBudget] = useState({ category: '', limit_amount: '' });
  const [importing, setImporting] = useState(false);

  function load() {
    api.get(`/budget/summary?month=${month}`).then(setSummary);
    api.get(`/budget/budgets?month=${month}`).then(setBudgets);
    api.get(`/budget/transactions?month=${month}`).then(setTxns);
  }
  useEffect(load, [month]);

  const categories = useMemo(() => {
    const s = new Set(budgets.map((b) => b.category));
    txns.forEach((t) => s.add(t.category));
    return [...s].filter(Boolean).sort();
  }, [budgets, txns]);

  async function addTx() {
    if (!form.amount) return;
    await api.post('/budget/transactions', { ...form, amount: Number(form.amount) });
    setForm(blankTx());
    load();
  }
  async function delTx(id) {
    await api.del(`/budget/transactions/${id}`);
    load();
  }
  async function saveBudget(category, limit_amount) {
    await api.post('/budget/budgets', { category, month, limit_amount });
    setNewBudget({ category: '', limit_amount: '' });
    load();
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Budget</h1>
          <p className="page-sub">Manual entry · CSV import · monthly limits</p>
        </div>
        <div className="att-actions">
          <Input
            type="month"
            className="w-auto"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
          <Button variant="ghost" onClick={() => setImporting(true)}>Import CSV</Button>
        </div>
      </div>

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
                    defaultValue={b.limit_amount}
                    onBlur={(e) => Number(e.target.value) !== b.limit_amount && saveBudget(b.category, e.target.value)}
                  />
                  <span className={'pct' + (b.pct >= 100 ? ' over' : b.pct >= 80 ? ' warn' : '')}>{b.pct}%</span>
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
            <Button size="sm" onClick={() => newBudget.category && saveBudget(newBudget.category, newBudget.limit_amount)}
            >
              Set
            </Button>
          </div>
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
              <Button onClick={addTx}>Add</Button>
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
                    <Button variant="ghost" size="sm" onClick={() => delTx(t.id)}>✕</Button>
                  </td>
                </tr>
              ))}
            </tbody>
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
