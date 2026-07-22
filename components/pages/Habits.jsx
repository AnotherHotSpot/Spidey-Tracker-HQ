'use client';

import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { WEEK, parseYmd, addDays, today } from '@/lib/format';

// Longest consecutive-day run in a sorted list of 'YYYY-MM-DD' dates.
function bestStreak(dates) {
  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of dates) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  }
  return best;
}

// GitHub-style year grid: one column per week, Sunday on top.
function Heatmap({ dates, onToggle }) {
  const wrapRef = useRef(null);
  const done = new Set(dates);
  const t = today();

  // Start on the Sunday on/before (today - 364) so columns are whole weeks.
  const yearAgo = addDays(t, -364);
  const start = addDays(yearAgo, -parseYmd(yearAgo).getDay());
  const cells = [];
  for (let d = start; ; d = addDays(d, 1)) {
    cells.push(d);
    if (d >= t && parseYmd(d).getDay() === 6) break; // pad out the last column
  }

  useEffect(() => {
    // Most recent weeks are the interesting part — start scrolled to the end.
    const el = wrapRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);

  return (
    <div className="heatmap-wrap" ref={wrapRef}>
      <div className="heatmap">
        {cells.map((d) =>
          d > t ? (
            <span key={d} className="hm-cell future" />
          ) : (
            <button
              key={d}
              className={'hm-cell' + (done.has(d) ? ' on' : '')}
              title={d + (done.has(d) ? ' · done' : '')}
              onClick={() => onToggle(d)}
            />
          )
        )}
      </div>
    </div>
  );
}

export default function Habits() {
  const [habits, setHabits] = useState(null);
  const [history, setHistory] = useState({});
  const [name, setName] = useState('');

  function load() {
    api.get('/habits').then(setHabits);
    api.get('/habits/history').then((h) => setHistory(h.byHabit || {}));
  }
  useEffect(load, []);

  async function add() {
    if (!name.trim()) return;
    await api.post('/habits', { name });
    setName('');
    load();
  }
  async function toggle(id, date) {
    await api.post(`/habits/${id}/toggle`, date ? { date } : {});
    load();
  }
  async function remove(id) {
    if (!confirm('Delete this habit and its history?')) return;
    await api.del(`/habits/${id}`);
    load();
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Habits</h1>
          <p className="page-sub">Daily check-ins & streaks</p>
        </div>
      </div>

      <Card>
        <div className="task-add">
          <Input
            className="flex-1 min-w-0"
            placeholder="New habit — e.g. Study 1h"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <Button onClick={add}>Add habit</Button>
        </div>
      </Card>

      <div className="grid" style={{ marginTop: 16 }}>
        {habits?.length === 0 && <Card className="text-muted-foreground">No habits yet.</Card>}
        {habits?.map((h) => {
          const dates = history[h.id] || [];
          return (
            <Card key={h.id} className="habit-card">
              <div className="habit-card-head">
                <div>
                  <h2 className="class-name">{h.name}</h2>
                  <span className="streak">
                    🔥 {h.streak} day{h.streak === 1 ? '' : 's'}
                  </span>
                </div>
                <Button variant="ghost" size="sm" onClick={() => remove(h.id)}><X className="size-3" /></Button>
              </div>
              <div className="week-dots">
                {h.week.map((d) => (
                  <button
                    key={d.date}
                    className={'wd' + (d.done ? ' on' : '')}
                    title={d.date}
                    onClick={() => toggle(h.id, d.date)}
                  >
                    {WEEK[parseYmd(d.date).getDay()][0]}
                  </button>
                ))}
              </div>
              <Heatmap dates={dates} onToggle={(d) => toggle(h.id, d)} />
              <div className="hm-meta">
                {dates.length} day{dates.length === 1 ? '' : 's'} in the last year
                {dates.length > 0 && <> · best streak {bestStreak(dates)}</>}
              </div>
              {/* done -> recedes to ghost; not done -> the ember call to action */}
              <Button
                variant={h.doneToday ? 'ghost' : 'default'}
                onClick={() => toggle(h.id)}
              >
                {h.doneToday ? <><Check className="size-4" /> Done today</> : 'Mark done today'}
              </Button>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
