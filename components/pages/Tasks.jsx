'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { today, addDays } from '@/lib/format';

const blank = () => ({ title: '', due_date: today(), priority: 'med', class_id: '', notes: '', repeat: 'none' });

const REPEAT_LABEL = { daily: 'daily', weekly: 'weekly', monthly: 'monthly' };
const PRIORITIES = [['high', 'High'], ['med', 'Med'], ['low', 'Low']];
const REPEATS = [['none', 'No repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']];

// How many completed tasks to render before "show all" — the done list is
// append-only and grows forever, and pouring hundreds of rows into the DOM to
// look at the last few is pure cost.
const DONE_PAGE = 15;

const dayOf = (t) => (t.due_date || '').slice(0, 10);

const FILTERS = {
  all: { label: 'All', test: () => true },
  overdue: { label: 'Overdue', test: (t, ctx) => dayOf(t) && dayOf(t) < ctx.today },
  today: { label: 'Today', test: (t, ctx) => dayOf(t) === ctx.today },
  week: { label: 'Next 7 days', test: (t, ctx) => dayOf(t) >= ctx.today && dayOf(t) <= ctx.weekEnd },
  nodate: { label: 'No date', test: (t) => !dayOf(t) },
};

export default function Tasks() {
  const [tasks, setTasks] = useState([]);
  const [classes, setClasses] = useState([]);
  const [form, setForm] = useState(blank());
  const [showDone, setShowDone] = useState(false);
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE);
  const [filter, setFilter] = useState('all');
  const [classFilter, setClassFilter] = useState('__all');
  const [editing, setEditing] = useState(null); // a full task draft being edited
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  // Sequence-gated like the other tabs: a toggle and a reload can overlap, and
  // an older list landing last would resurrect a row that was just removed.
  const seq = useRef(0);
  function load() {
    const mine = ++seq.current;
    api.get('/tasks')
      .then((list) => { if (mine === seq.current) { setTasks(list); setErr(null); } })
      // Keep the list on screen rather than blanking it — a failed refresh used
      // to leave the page looking like you had no tasks at all.
      .catch((e) => { if (mine === seq.current) setErr(e.message); });
  }
  useEffect(() => {
    load();
    api.get('/classes').then(setClasses).catch(() => setClasses([]));
  }, []);

  // Live refresh off the os_events bus, the same wiring Calendar has had since
  // v0.70.0. Without it a task added by voice (or from Today) never showed up
  // here — the one page whose entire job is listing tasks.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws, closed = false, retry = null;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'os.event' && ['tasks', 'classes'].includes(m.source)) loadRef.current();
      };
      ws.onclose = () => { if (!closed) retry = setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, []);

  // Every mutation goes through this: one place for the in-flight guard (Enter
  // twice used to post twice) and for surfacing failures instead of throwing
  // into an unhandled rejection.
  async function run(fn) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { await fn(); load(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }

  function add() {
    if (!form.title.trim()) return;
    run(async () => {
      await api.post('/tasks', { ...form, class_id: form.class_id || null });
      // Keep the due date and class: adding five things for one class on one
      // day shouldn't mean re-picking both every time.
      setForm({ ...blank(), due_date: form.due_date, class_id: form.class_id });
    });
  }
  const toggle = (t) => run(() => api.post(`/tasks/${t.id}/toggle`, {}));
  function remove(t) {
    // A single unconfirmed click used to destroy a task outright, with no undo.
    if (!confirm(`Delete “${t.title}”?`)) return;
    run(() => api.del(`/tasks/${t.id}`));
  }
  function saveEdit() {
    if (!editing.title.trim()) return;
    run(async () => {
      await api.patch(`/tasks/${editing.id}`, {
        title: editing.title,
        due_date: editing.due_date || null,
        priority: editing.priority,
        class_id: editing.class_id || null,
        repeat: editing.repeat || 'none',
        notes: editing.notes,
      });
      setEditing(null);
    });
  }

  const ctx = useMemo(() => ({ today: today(), weekEnd: addDays(today(), 7) }), []);

  const { open, done, openTotal } = useMemo(() => {
    const isDone = (x) => x.status === 'done';
    const inClass = (x) => classFilter === '__all' || String(x.class_id ?? '') === classFilter;
    const openAll = tasks.filter((x) => !isDone(x) && inClass(x));
    return {
      openTotal: openAll.length,
      open: openAll
        .filter((x) => FILTERS[filter].test(x, ctx))
        .map((x) => ({
          ...x,
          overdue: Boolean(dayOf(x)) && dayOf(x) < ctx.today,
          dueToday: dayOf(x) === ctx.today,
        })),
      done: tasks
        .filter((x) => isDone(x) && inClass(x))
        .sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || ''))),
    };
  }, [tasks, filter, classFilter, ctx]);

  const counts = useMemo(() => {
    const openAll = tasks.filter((x) => x.status !== 'done');
    return Object.fromEntries(
      Object.keys(FILTERS).map((k) => [k, openAll.filter((t) => FILTERS[k].test(t, ctx)).length])
    );
  }, [tasks, ctx]);

  // A repeat only fires off the due date, so a recurring task without one just
  // silently never recurs. Say so at the point of entry.
  const repeatNeedsDate = form.repeat !== 'none' && !form.due_date;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-sub">
            {openTotal} open · {done.length} done
            {counts.overdue > 0 && <span className="overdue"> · {counts.overdue} overdue</span>}
          </p>
        </div>
      </div>

      {err && <div className="form-err">{err}</div>}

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
            aria-label="Due date"
            value={form.due_date}
            onChange={(e) => setForm({ ...form, due_date: e.target.value })}
          />
          <Select value={form.priority} onValueChange={(v) => setForm({ ...form, priority: v })}>
            <SelectTrigger className="flex-1 min-w-0" aria-label="Priority"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PRIORITIES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={form.class_id || '__none'}
            onValueChange={(v) => setForm({ ...form, class_id: v === '__none' ? '' : v })}
          >
            <SelectTrigger className="flex-1 min-w-0" aria-label="Class"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__none">No class</SelectItem>
              {classes.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={form.repeat} onValueChange={(v) => setForm({ ...form, repeat: v })}>
            <SelectTrigger className="flex-1 min-w-0" aria-label="Repeat" title="Repeat — completing the task schedules the next one"><SelectValue /></SelectTrigger>
            <SelectContent>
              {REPEATS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={add} disabled={busy || !form.title.trim()}>Add</Button>
        </div>
        {repeatNeedsDate && (
          <p className="note" style={{ marginTop: 8 }}>
            A repeating task needs a due date — the next one is scheduled from it.
          </p>
        )}
      </Card>

      <div className="task-filters">
        {Object.entries(FILTERS).map(([k, f]) => (
          <button
            key={k}
            className={'pl-sort' + (filter === k ? ' on' : '')}
            onClick={() => setFilter(k)}
            aria-pressed={filter === k}
          >
            {f.label}{counts[k] ? ` ${counts[k]}` : ''}
          </button>
        ))}
        <span className="spacer" />
        {classes.length > 0 && (
          <Select value={classFilter} onValueChange={setClassFilter}>
            <SelectTrigger className="w-auto min-w-0" aria-label="Filter by class"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all">All classes</SelectItem>
              <SelectItem value="">No class</SelectItem>
              {classes.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      <Card style={{ marginTop: 16 }}>
        <CardTitleEmber>
          Open{filter !== 'all' && <span className="count count-neutral">{open.length}</span>}
        </CardTitleEmber>
        {open.length === 0 ? (
          <p className="empty">
            {openTotal === 0 ? 'No open tasks. 🎉' : `Nothing matches “${FILTERS[filter].label}”.`}
          </p>
        ) : (
          <ul className="list">
            {open.map((t) => (
              <li key={t.id} className="row task-row">
                <button
                  className="check-btn"
                  onClick={() => toggle(t)}
                  disabled={busy}
                  aria-label={`Complete ${t.title}`}
                />
                <span className={`prio prio-${t.priority}`} title={`${t.priority} priority`} />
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
                    {t.due_date
                      ? (t.overdue ? 'overdue · ' : t.dueToday ? 'due today · ' : 'due ') + dayOf(t)
                      : 'no due date'}
                    {t.class_name ? ' · ' + t.class_name : ''}
                  </span>
                  {t.notes && <span className="row-notes">{t.notes}</span>}
                </span>
                {/* The PATCH endpoint has always existed and nothing called it:
                    fixing a typo meant deleting the task and retyping it. */}
                <Button
                  variant="ghost"
                  size="sm"
                  title="Edit task"
                  aria-label={`Edit ${t.title}`}
                  onClick={() => setEditing({ ...t, class_id: t.class_id ? String(t.class_id) : '', notes: t.notes || '', repeat: t.repeat || 'none', due_date: dayOf(t) })}
                >✎</Button>
                <Button variant="ghost" size="sm" title="Delete task" aria-label={`Delete ${t.title}`} onClick={() => remove(t)}>✕</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {done.length > 0 && (
        <Card style={{ marginTop: 16 }}>
          <CardTitleEmber
            onClick={() => setShowDone(!showDone)}
            style={{ cursor: 'pointer' }}
            role="button"
            tabIndex={0}
            aria-expanded={showDone}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowDone(!showDone); } }}
          >
            Completed · {done.length} {showDone ? '▾' : '▸'}
          </CardTitleEmber>
          {showDone && (
            <>
              <ul className="list">
                {done.slice(0, doneLimit).map((t) => (
                  <li key={t.id} className="row task-row">
                    <button
                      className="check-btn done"
                      onClick={() => toggle(t)}
                      disabled={busy}
                      aria-label={`Reopen ${t.title}`}
                    >✓</button>
                    <span className="row-main">
                      <span className="row-title strike">{t.title}</span>
                      {/* Completed rows showed the title and nothing else, so
                          you could not tell when anything had been done. */}
                      <span className="row-sub">
                        {t.completed_at ? 'done ' + t.completed_at.slice(0, 10) : 'done'}
                        {t.due_date ? ` · was due ${dayOf(t)}` : ''}
                        {t.class_name ? ' · ' + t.class_name : ''}
                      </span>
                    </span>
                    <Button variant="ghost" size="sm" title="Delete task" aria-label={`Delete ${t.title}`} onClick={() => remove(t)}>✕</Button>
                  </li>
                ))}
              </ul>
              {done.length > doneLimit && (
                <button className="pl-sort" style={{ marginTop: 8 }} onClick={() => setDoneLimit(done.length)}>
                  Show all {done.length}
                </button>
              )}
            </>
          )}
        </Card>
      )}

      {editing && (
        <Card style={{ marginTop: 16 }} className="task-edit">
          <CardTitleEmber>Edit task</CardTitleEmber>
          <div className="form">
            <label className="field">
              <span>Title</span>
              <Input
                autoFocus
                value={editing.title}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditing(null); }}
              />
            </label>
            <div className="field-row">
              <label className="field">
                <span>Due date</span>
                <Input type="date" value={editing.due_date || ''} onChange={(e) => setEditing({ ...editing, due_date: e.target.value })} />
              </label>
              <label className="field">
                <span>Priority</span>
                <Select value={editing.priority || 'med'} onValueChange={(v) => setEditing({ ...editing, priority: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{PRIORITIES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                </Select>
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Class</span>
                <Select
                  value={editing.class_id || '__none'}
                  onValueChange={(v) => setEditing({ ...editing, class_id: v === '__none' ? '' : v })}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No class</SelectItem>
                    {classes.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              <label className="field">
                <span>Repeat</span>
                <Select value={editing.repeat || 'none'} onValueChange={(v) => setEditing({ ...editing, repeat: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{REPEATS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                </Select>
              </label>
            </div>
            {/* `notes` was in the new-task state object and had no input
                anywhere, so the column could only ever be written by the agent. */}
            <label className="field">
              <span>Notes</span>
              <Textarea rows={3} value={editing.notes || ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} />
            </label>
            {editing.repeat !== 'none' && !editing.due_date && (
              <p className="note">A repeating task needs a due date — the next one is scheduled from it.</p>
            )}
            <div className="form-actions">
              <span className="spacer" />
              <Button variant="ghost" onClick={() => setEditing(null)} type="button">Cancel</Button>
              <Button onClick={saveEdit} disabled={busy || !editing.title.trim()} type="button">Save</Button>
            </div>
          </div>
        </Card>
      )}
    </section>
  );
}
