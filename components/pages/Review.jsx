'use client';

import { useEffect, useState } from 'react';
import { Bar } from '@/components/ui/bar';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { api } from '@/lib/api';
import { money } from '@/lib/format';

export default function Review() {
  const [r, setR] = useState(null);
  useEffect(() => {
    api.get('/review').then(setR);
  }, []);
  if (!r) return <Card className="text-muted-foreground">Loading…</Card>;

  const budgetPct = r.spending.budgetTotal
    ? Math.round((r.spending.monthSpent / r.spending.budgetTotal) * 100)
    : null;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Weekly Review</h1>
          <p className="page-sub">{r.start} → {r.end}</p>
        </div>
      </div>

      <div className="grid">
        <Card>
          <CardTitleEmber>Attendance</CardTitleEmber>
          <div className="big-stat">
            {r.attendance.rate == null ? '—' : r.attendance.rate + '%'}
          </div>
          <p className="muted">
            {r.attendance.attended} attended · {r.attendance.missed} missed ·{' '}
            {r.attendance.pending} pending
          </p>
        </Card>

        <Card>
          <CardTitleEmber>Spending</CardTitleEmber>
          <div className="big-stat">{money(r.spending.weekSpent)}</div>
          <p className="muted">this week</p>
          <Bar pct={budgetPct || 0} className="mt-2.5" />
          <p className="muted" style={{ marginTop: 6 }}>
            {money(r.spending.monthSpent)} / {money(r.spending.budgetTotal)} this month
            {budgetPct != null ? ` (${budgetPct}%)` : ''}
          </p>
        </Card>

        <Card>
          <CardTitleEmber>Tasks</CardTitleEmber>
          <div className="big-stat">{r.tasks.completed}</div>
          <p className="muted">completed this week</p>
          {r.tasks.overdueOpen > 0 && (
            <p className="row-sub overdue">{r.tasks.overdueOpen} still overdue</p>
          )}
        </Card>

        <Card>
          <CardTitleEmber>Habits held</CardTitleEmber>
          {r.habits.length === 0 ? (
            <p className="empty">No habits tracked.</p>
          ) : (
            <ul className="list">
              {r.habits.map((h) => (
                <li key={h.name} className="row">
                  <span className="row-main"><span className="row-title">{h.name}</span></span>
                  <span className="habit-score">{h.days}/7</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </section>
  );
}
