'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { today } from '@/lib/format';

const blank = () => ({ title: '', due_date: today(), priority: 'med', class_id: '', notes: '', repeat: 'none' });

const REPEAT_LABEL = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' };

export default function Tasks() {
  const [tasks, setTasks] = useState([]);
  const [classes, setClasses] = useState([]);
  const [form, setForm] = useState(blank());
  const [showDone, setShowDone] = useState(false);

  function load() {
    api.get('/tasks').then(setTasks);
  }
  useEffect(() => {
    load();
    api.get('/classes').then(setClasses);
  }, []);

  async function add() {
    if (!form.title.trim()) return;
    await api.post('/tasks', { ...form, class_id: form.class_id || null });
    setForm(blank());
    load();
  }
  async function toggle(id) {
    await api.post(`/tasks/${id}/toggle`, {});
    load();
  }
  async function remove(id) {
    await api.del(`/tasks/${id}`);
    load();
  }

  const { open, done } = useMemo(() => {
    const t = today();
    const open = tasks.filter((x) => x.status !== 'done').map((x) => ({
      ...x,
      overdue: x.due_date && x.due_date.slice(0, 10) < t,
      dueToday: x.due_date && x.due_date.slice(0, 10) === t,
    }));
    return { open, done: tasks.filter((x) => x.status === 'done') };
  }, [tasks]);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-sub">{open.length} open · {done.length} done</p>
        </div>
      </div>

      <Card>
        <div className="task-add">
          <Input
            className="flex-1 min-w-0"
            placeholder="Add a task…"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && add()}
          />
          <Input
            type="date"
            className="flex-1 min-w-0"
            value={form.due_date}
            onChange={(e) => setForm({ ...form, due_date: e.target.value })}
          />
          <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v })}>
            <SelectTrigger className="flex-1 min-w-0"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="med">Med</SelectItem>
              <SelectItem value="low">Low</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={form.class_id || '__none'}
            onValueChange={(v) => setForm({ ...form, class_id: v === '__none' ? '' : v })}
          >
            <SelectTrigger className="flex-1 min-w-0"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">No class</SelectItem>
              {classes.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={form.repeat} onValueChange={(v) => setForm({ ...form, repeat: v })}>
            <SelectTrigger className="flex-1 min-w-0" title="Repeat — completing the task schedules the next one"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No repeat</SelectItem>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
            </SelectContent>
          </Select>
          <Button onClick={add}>Add</Button>
        </div>
      </Card>

      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber>Open</CardTitleEmber>
        {open.length === 0 ? (
          <p className="empty">No open tasks. 🎉</p>
        ) : (
          <ul className="list">
            {open.map((t) => (
              <li key={t.id} className="row task-row">
                <button className="check-btn" onClick={() => toggle(t.id)} aria-label="complete" />
                <span className={`prio prio-${t.priority}`} />
                <span className="row-main">
                  <span className="row-title">
                    {t.title}
                    {REPEAT_LABEL[t.repeat] && (
                      <span className="repeat-badge" title={`Repeats ${REPEAT_LABEL[t.repeat]}`}>
                        ↻ {REPEAT_LABEL[t.repeat]}
                      </span>
                    )}
                  </span>
                  <span className={'row-sub' + (t.overdue ? ' overdue' : '')}>
                    {t.due_date ? (t.overdue ? 'overdue · ' : t.dueToday ? 'due today · ' : 'due ') + t.due_date.slice(0, 10) : 'no due date'}
                    {t.class_name ? ' · ' + t.class_name : ''}
                  </span>
                </span>
                <Button variant="ghost" size="sm" onClick={() => remove(t.id)}>✕</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {done.length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <CardTitleEmber onClick={() => setShowDone(!showDone)} style={{ cursor: 'pointer' }}>
            Completed · {done.length} {showDone ? '▾' : '▸'}
          </CardTitleEmber>
          {showDone && (
            <ul className="list">
              {done.map((t) => (
                <li key={t.id} className="row task-row">
                  <button className="check-btn done" onClick={() => toggle(t.id)}>✓</button>
                  <span className="row-main">
                    <span className="row-title strike">{t.title}</span>
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => remove(t.id)}>✕</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </section>
  );
}
