'use client';

// PROGRESS — one page for the rhythm and the destination.
//
// This was two pages until v0.127.0: /habits (daily ✓ + streak) and /goals
// (a target with a deadline). They died together, and the reason was visible in
// the data — the sole habit was "study for pentest plus" and the sole active
// goal was "Complete 20 PenTest+ study sessions". One intention, entered into
// two systems that could not see each other, so neither ever felt worth
// opening.
//
// The split that DOES mean something is kept: a habit is a rhythm with no
// finish line (the streak is the point), a goal is a destination (a number and
// a deadline). What is new is the wire between them — a goal can name a habit,
// and checking that habit fills the goal's bar. Daily sits above Targets
// because that is the order you use them in.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { Bar } from '@/components/ui/bar';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import Modal from '@/components/Modal';
import { api } from '@/lib/api';
import { WEEK, parseYmd, addDays, today } from '@/lib/format';
import { bestStreak } from '@/lib/streak';

// Each preset fixes what counts (source_filter) and how it's measured (metric).
// The two "manual" presets count only what you log here — the home for percent
// trackers and things HQ can't observe on its own. Manual is FIRST and the
// form default: auto-tracked presets silently tick up as unrelated activity
// happens (a completed task, a class), which reads as the goal "adding one by
// itself" — that behavior is now strictly opt-in.
// `habit` is the one preset whose filter is not fixed here: the server derives
// it from the chosen habit_id (backend/lib/goals.js goalBody), because a filter
// and a habit_id that disagree would be unfixable from this form.
const PRESETS = {
  manual:    { label: 'Manual count — you log it', filter: { sources: ['manual'] }, metric: 'count' },
  habit:     { label: 'A daily habit — checking it fills this', filter: null, metric: 'count' },
  percent:   { label: 'Percent complete — you set it', filter: { sources: ['manual'] }, metric: 'percent' },
  any:       { label: 'Any activity', filter: {}, metric: 'count' },
  tasks:     { label: 'Tasks completed', filter: { event_types: ['task.completed'] }, metric: 'count' },
  classes:   { label: 'Classes attended', filter: { event_types: ['class.attended'] }, metric: 'count' },
  class_min: { label: 'Minutes in class', filter: { event_types: ['class.attended'] }, metric: 'minutes' },
  shipped:   { label: 'Projects shipped', filter: { event_types: ['project.shipped'] }, metric: 'count' },
  habits:    { label: 'Any habit check-in', filter: { event_types: ['habit.checked'] }, metric: 'count' },
  medical:   { label: 'Medical appts', filter: { event_types: ['medical.appointment_attended'] }, metric: 'count' },
};
const CATEGORIES = ['Health', 'Fitness', 'Career', 'Learning', 'Finance', 'Personal', 'Relationships'];
const CADENCE_LABEL = { weekly: 'This week', monthly: 'This month', yearly: 'This year' };
const PACE_LABEL = { met: '✓ met', ahead: '▲ ahead', on_track: '● on track', behind: '▼ behind' };

// One-tap increments for the log-an-amount goals — the common "+N" you'd
// otherwise type into the amount box.
const QUICK_ADDS = [1, 2, 5, 10];

const unit = (metric) => (metric === 'minutes' ? ' min' : metric === 'percent' ? '%' : '');
const fmtVal = (v, metric) =>
  metric === 'currency' ? `$${Number(v).toLocaleString()}` : `${Math.round(Number(v) * 100) / 100}${unit(metric)}`;

// ---- the progress bar with 25/50/75 milestone ticks ----------------------
function GoalBar({ goal }) {
  return (
    <div className="goal-bar-wrap">
      <Bar pct={goal.progress_pct} tone={goal.pace_status === 'behind' ? 'warn' : 'ember'} />
      {[25, 50, 75].map((m) => (
        <span
          key={m}
          className={'ms-tick' + (goal.progress_pct >= m ? ' hit' : '')}
          style={{ left: `${m}%` }}
        />
      ))}
    </div>
  );
}

// ---- per-goal progress controls ------------------------------------------
// Percent goals only make sense to SET (goalProgress reads the latest value);
// everything else logs an amount with the ±N buttons — up to add progress,
// down to walk back an over-count (the engine just sums the logged values).
function ProgressControls({ goal, onAdd, onSet }) {
  const [amt, setAmt] = useState('');
  const submit = (fn) => {
    const n = Number(amt);
    if (!Number.isFinite(n) || n === 0) return;
    fn(n);
    setAmt('');
  };
  if (goal.metric_type === 'percent') {
    return (
      <div className="prog-controls">
        <Input
          className="prog-amt" type="number" inputMode="decimal" placeholder="%"
          value={amt} onChange={(e) => setAmt(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit(onSet)}
        />
        <Button size="sm" variant="secondary" onClick={() => submit(onSet)}>Set&nbsp;%</Button>
      </div>
    );
  }
  return (
    <div className="prog-controls">
      <div className="qa-row">
        {QUICK_ADDS.map((n) => (
          <button key={'m' + n} className="qa-inc qa-dec" onClick={() => onAdd(-n)} title={`Log −${n}`}>
            −{n}
          </button>
        ))}
      </div>
      <div className="qa-row">
        {QUICK_ADDS.map((n) => (
          <button key={'p' + n} className="qa-inc" onClick={() => onAdd(n)} title={`Log +${n}`}>
            +{n}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- Daily: habits -------------------------------------------------------
// GitHub-style year grid: one column per week, Sunday on top. Moved here from
// the retired Habits page; it is the best thing that page had and the reason
// habits survived the merge at all.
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

// One compact row per habit. The year heatmap is behind a click rather than
// always-on: three expanded habit cards used to push the goals — the things the
// habits are supposed to be feeding — entirely below the fold.
function DailyRow({ habit, dates, feeds, busy, onToggle, onRename, onDelete }) {
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(null);

  return (
    <div className="daily">
      <div className="daily-head">
        <Button
          variant={habit.doneToday ? 'secondary' : 'default'}
          size="sm"
          className="daily-tick"
          aria-pressed={habit.doneToday}
          title={habit.doneToday ? 'Done today — click to undo' : 'Mark done today'}
          disabled={busy}
          onClick={() => onToggle()}
        >
          {habit.doneToday ? <Check className="size-4" /> : ''}
        </Button>

        <div className="daily-id">
          {renaming !== null ? (
            <Input
              autoFocus
              value={renaming}
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { onRename(renaming); setRenaming(null); }
                if (e.key === 'Escape') setRenaming(null);
              }}
              onBlur={() => { onRename(renaming); setRenaming(null); }}
              aria-label={`Rename ${habit.name}`}
            />
          ) : (
            <button className="daily-name" title="Click to rename" onClick={() => setRenaming(habit.name)}>
              {habit.name}
            </button>
          )}
          {/* The wire made visible: without this the habit and the target it
              feeds look like two unrelated things again. */}
          {feeds.length > 0 && (
            <span className="daily-feeds" title="Checking this fills these targets">
              → {feeds.map((g) => g.title).join(' · ')}
            </span>
          )}
        </div>

        <span className="week-dots">
          {habit.week.map((d) => (
            <button
              key={d.date}
              className={'wd' + (d.done ? ' on' : '')}
              title={`${WEEK[parseYmd(d.date).getDay()]} ${d.date}${d.done ? ' · done' : ''}`}
              aria-label={`${WEEK[parseYmd(d.date).getDay()]} ${d.date}${d.done ? ', done' : ', not done'}`}
              aria-pressed={d.done}
              disabled={busy}
              onClick={() => onToggle(d.date)}
            >
              {WEEK[parseYmd(d.date).getDay()].slice(0, 2)}
            </button>
          ))}
        </span>

        <span className="streak" title="Current streak">🔥 {habit.streak}</span>
        <button className="daily-more" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Year history">
          {open ? '▾' : '▸'}
        </button>
        <Button variant="ghost" size="sm" aria-label={`Delete ${habit.name}`} title={`Delete ${habit.name}`} onClick={onDelete}>
          <X className="size-3" />
        </Button>
      </div>

      {open && (
        <div className="daily-year">
          <Heatmap dates={dates} onToggle={onToggle} />
          <div className="hm-meta">
            {dates.length} day{dates.length === 1 ? '' : 's'} in the last year
            {dates.length > 0 && <> · best streak {bestStreak(dates)}</>}
          </div>
        </div>
      )}
    </div>
  );
}

function DailySection({ habits, history, goals, busy, onToggle, onAdd, onRename, onDelete }) {
  const [name, setName] = useState('');
  const feedsFor = (habitId) => goals.filter((g) => g.habit_id === habitId && g.status === 'active');

  return (
    <Card className="mb-4">
      <CardTitleEmber>
        Daily
        {habits.length > 0 && <span className="count count-neutral">{habits.filter((h) => h.doneToday).length}/{habits.length}</span>}
      </CardTitleEmber>
      <p className="note" style={{ marginTop: -4 }}>
        The rhythm — no finish line, the streak is the point. Check one off and any target it feeds moves with it.
      </p>

      {habits === null ? null : habits.length === 0 ? (
        <p className="empty">No daily habits yet — add one below.</p>
      ) : (
        habits.map((h) => (
          <DailyRow
            key={h.id}
            habit={h}
            dates={history[h.id] || []}
            feeds={feedsFor(h.id)}
            busy={busy}
            onToggle={(date) => onToggle(h.id, date)}
            onRename={(next) => onRename(h, next)}
            onDelete={() => onDelete(h)}
          />
        ))
      )}

      <div className="task-add" style={{ marginTop: 12 }}>
        <Input
          className="flex-1 min-w-0"
          placeholder="New daily habit — e.g. Study 1h"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { onAdd(name.trim()); setName(''); } }}
        />
        <Button disabled={busy || !name.trim()} onClick={() => { onAdd(name.trim()); setName(''); }}>Add habit</Button>
      </div>
    </Card>
  );
}

// ---- an active goal row ---------------------------------------------------
function GoalCard({ goal, habitName, onOpen, onAdd, onSet }) {
  return (
    <div className="goalx">
      <div className="goalx-head">
        <button className="goalx-title" onClick={onOpen} title="Open goal">
          {goal.title}
          {goal.recurring ? <span className="recur-chip" title="Recurring — re-arms each period">↻</span> : null}
          {goal.streak > 1 ? <span className="streak-chip" title={`${goal.streak} periods in a row`}>🔥{goal.streak}</span> : null}
          <span className={`pace-chip ${goal.pace_status}`}>{PACE_LABEL[goal.pace_status]}</span>
        </button>
        <span className="muted mono-sm goalx-metric">
          {fmtVal(goal.current, goal.metric_type)} / {fmtVal(goal.target_value, goal.metric_type)} · {goal.days_remaining}d left
        </span>
      </div>
      <GoalBar goal={goal} />
      {goal.description ? <p className="goalx-desc">{goal.description}</p> : null}
      {/* A habit-fed goal deliberately has no ±N buttons: its number comes from
          the check-ins above, and letting you also hand-log here would produce
          a bar that disagrees with the habit's own streak. */}
      {goal.habit_id ? (
        <p className="goalx-fed">Fed by your <b>{habitName || 'daily habit'}</b> check-ins ↑</p>
      ) : (
        <ProgressControls goal={goal} onAdd={onAdd} onSet={onSet} />
      )}
    </div>
  );
}

export default function Goals() {
  const [goals, setGoals] = useState([]);
  const [habits, setHabits] = useState([]);
  const [history, setHistory] = useState({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    title: '', description: '', category: '', preset: 'manual', target_value: 5, cadence: 'weekly',
    recurring: false, habit_id: 0,
  });
  const [detail, setDetail] = useState(null); // { ...goalView, periods, timeline }
  const [edit, setEdit] = useState(null);      // editable copy of detail fields

  function loadGoals() { api.get('/productivity/goals').then(setGoals).catch(() => {}); }
  function loadHabits() {
    // Both were bare .then()s on the old page: a failed fetch became an
    // unhandled rejection and left the list null, rendering neither the habits
    // NOR the empty state — just a bare add box.
    return Promise.all([
      api.get('/habits').then(setHabits),
      api.get('/habits/history').then((h) => setHistory(h.byHabit || {})),
    ]).then(() => setErr(null)).catch((e) => { setErr(e.message); setHabits((cur) => cur ?? []); });
  }
  useEffect(() => { loadGoals(); loadHabits(); }, []);

  // Habit mutations reload the goals too — a check-in moves any goal that habit
  // feeds, and a bar that only updated on refresh would make the whole point of
  // the merge invisible.
  async function runHabit(fn) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { await fn(); await loadHabits(); loadGoals(); await refreshDetail(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }
  const toggleHabit = (id, date) => runHabit(() => api.post(`/habits/${id}/toggle`, date ? { date } : {}));
  const addHabit = (name) => runHabit(() => api.post('/habits', { name }));
  function renameHabit(h, next) {
    const name = (next || '').trim();
    if (!name || name === h.name) return;
    runHabit(() => api.patch(`/habits/${h.id}`, { name }));
  }
  function deleteHabit(h) {
    const fed = goals.filter((g) => g.habit_id === h.id);
    const warn = fed.length
      ? `\n\n${fed.length} target${fed.length === 1 ? '' : 's'} (${fed.map((g) => g.title).join(', ')}) will be detached and go back to manual logging.`
      : '';
    if (!confirm(`Delete "${h.name}" and its entire check-in history? This cannot be undone.${warn}`)) return;
    runHabit(() => api.del(`/habits/${h.id}`));
  }

  async function openDetail(id) {
    const d = await api.get(`/productivity/goals/${id}`);
    setDetail(d);
    setEdit({
      title: d.title, description: d.description || '', category: d.category || '',
      target_value: d.target_value, cadence: d.cadence, recurring: !!d.recurring,
    });
  }
  async function refreshDetail() {
    if (detail) { try { setDetail(await api.get(`/productivity/goals/${detail.id}`)); } catch { /* closed */ } }
  }
  // Any mutation reloads the list and, if a goal is open, its detail.
  const after = async () => { loadGoals(); await refreshDetail(); };

  async function createGoal() {
    if (!form.title.trim()) return;
    const p = PRESETS[form.preset];
    const habitFed = form.preset === 'habit';
    if (habitFed && !form.habit_id) { setErr('Pick which habit feeds this target.'); return; }
    setErr(null);
    try {
      await api.post('/productivity/goals', {
        title: form.title.trim(),
        description: form.description.trim() || null,
        category: form.category.trim() || null,
        cadence: form.cadence,
        metric_type: p.metric,
        target_value: Number(form.target_value) || 1,
        // habit_id wins: the server derives source_filter from it, so sending
        // both risks the two describing different things.
        ...(habitFed ? { habit_id: form.habit_id } : { source_filter: p.filter }),
        recurring: form.recurring,
      });
    } catch (e) { setErr(e.message); return; }
    setForm({ ...form, title: '', description: '' });
    setShowForm(false);
    loadGoals();
  }

  const addProgress = async (id, amount) => { await api.post(`/productivity/goals/${id}/progress`, { amount, mode: 'add' }); after(); };
  const setProgress = async (id, amount) => { await api.post(`/productivity/goals/${id}/progress`, { amount, mode: 'set' }); after(); };
  const undoProgress = async (goalId, eventId) => { await api.del(`/productivity/goals/${goalId}/progress?event=${eventId}`); after(); };

  async function saveEdit() {
    await api.patch(`/productivity/goals/${detail.id}`, {
      title: edit.title.trim() || detail.title,
      description: edit.description.trim(),
      category: edit.category.trim(),
      target_value: Number(edit.target_value) || 1,
      cadence: edit.cadence,
      recurring: edit.recurring,
    });
    after();
  }
  async function setStatus(status) { await api.patch(`/productivity/goals/${detail.id}`, { status }); after(); }
  // Sending habit_id: null also resets source_filter back to manual server-side
  // (backend/lib/goals.js), so the goal keeps working instead of filtering on a
  // habit it no longer names.
  async function detachHabit() { await api.patch(`/productivity/goals/${detail.id}`, { habit_id: null }); after(); }
  async function deleteGoal() {
    if (!confirm('Delete this goal? Its manual check-ins are removed from your score; auto-logged activity stays.')) return;
    await api.del(`/productivity/goals/${detail.id}`);
    setDetail(null); loadGoals();
  }

  const active = useMemo(() => goals.filter((g) => g.status === 'active'), [goals]);
  const finished = useMemo(() => goals.filter((g) => g.status !== 'active'), [goals]);
  const grouped = useMemo(() => {
    const m = new Map();
    for (const g of active) { const k = g.category || 'Uncategorized'; (m.get(k) || m.set(k, []).get(k)).push(g); }
    return [...m.entries()].sort((a, b) => (a[0] === 'Uncategorized' ? 1 : b[0] === 'Uncategorized' ? -1 : a[0].localeCompare(b[0])));
  }, [active]);

  const isPercent = PRESETS[form.preset].metric === 'percent';
  const habitName = (id) => habits.find((h) => h.id === id)?.name;

  return (
    <section className="goals-page">
      <div className="goals-top">
        <div>
          <h1 className="page-title">Progress</h1>
          <p className="muted">Daily habits are the rhythm; targets are the destination. Wire one to the other and check in once.</p>
        </div>
        <Button onClick={() => setShowForm((s) => !s)}>{showForm ? 'Close' : '＋ New target'}</Button>
      </div>

      {err && <div className="form-err">{err}</div>}

      <DailySection
        habits={habits}
        history={history}
        goals={goals}
        busy={busy}
        onToggle={toggleHabit}
        onAdd={addHabit}
        onRename={renameHabit}
        onDelete={deleteHabit}
      />

      {showForm && (
        <Card className="mb-4">
          <CardTitleEmber>New target</CardTitleEmber>
          <div className="goalx-form">
            <label className="field f-title">
              <span>Goal</span>
              <Input
                placeholder="e.g. Ship 2 projects · Read 12 books · Thesis to 100%"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && createGoal()}
              />
            </label>
            <label className="field f-desc">
              <span>Description <em className="opt">optional</em></span>
              <Textarea
                rows={2} placeholder="Why it matters, what “done” looks like…"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Life area</span>
              <Input
                list="dl-goal-cats" placeholder="Health, Career…"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              />
              <datalist id="dl-goal-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label className="field">
              <span>What counts</span>
              <Select
                value={form.preset}
                onValueChange={(v) => setForm({ ...form, preset: v, target_value: PRESETS[v].metric === 'percent' ? 100 : form.target_value })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(PRESETS)
                    // Hide the habit preset until there is a habit to attach —
                    // otherwise picking it strands you on a form you cannot
                    // submit, with the fix on a section you have scrolled past.
                    .filter(([k]) => k !== 'habit' || habits.length > 0)
                    .map(([k, p]) => <SelectItem key={k} value={k}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </label>
            {form.preset === 'habit' && (
              <label className="field">
                <span>Which habit</span>
                <Select value={String(form.habit_id || '')} onValueChange={(v) => setForm({ ...form, habit_id: Number(v) })}>
                  <SelectTrigger><SelectValue placeholder="Pick a daily habit…" /></SelectTrigger>
                  <SelectContent>
                    {habits.map((h) => <SelectItem key={h.id} value={String(h.id)}>{h.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
            )}
            <label className="field f-target">
              <span>Target{isPercent ? ' (%)' : ''}</span>
              <Input
                type="number" min="1" inputMode="numeric"
                value={form.target_value}
                onChange={(e) => setForm({ ...form, target_value: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Period</span>
              <Select value={form.cadence} onValueChange={(v) => setForm({ ...form, cadence: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="weekly">This week</SelectItem>
                  <SelectItem value="monthly">This month</SelectItem>
                  <SelectItem value="yearly">This year</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="field f-recur checkbox-row">
              <Checkbox checked={form.recurring} onCheckedChange={(v) => setForm({ ...form, recurring: !!v })} />
              <span>Recurring — re-arm automatically each period, and track the streak</span>
            </label>
            <Button className="f-add" disabled={!form.title.trim()} onClick={createGoal}>Create goal</Button>
          </div>
        </Card>
      )}

      {active.length === 0 && (
        <Card><p className="empty">No active targets yet — hit <strong>New target</strong> to set your first.</p></Card>
      )}

      {grouped.map(([cat, list]) => (
        <Card key={cat} className="mb-4">
          <CardTitleEmber>{cat}</CardTitleEmber>
          {list.map((g) => (
            <GoalCard
              key={g.id} goal={g}
              habitName={habitName(g.habit_id)}
              onOpen={() => openDetail(g.id)}
              onAdd={(n) => addProgress(g.id, n)}
              onSet={(n) => setProgress(g.id, n)}
            />
          ))}
        </Card>
      ))}

      {finished.length > 0 && (
        <Card className="mb-4">
          <CardTitleEmber>Finished</CardTitleEmber>
          {finished.map((g) => (
            <div key={g.id} className="goal-done" onClick={() => openDetail(g.id)} role="button" tabIndex={0}>
              <span className={g.status === 'met' ? 'pos' : 'muted'}>
                {g.status === 'met' ? '✓' : g.status === 'archived' ? '▢' : '✕'} {g.title}
              </span>
              <span className="mono-sm muted">{fmtVal(g.current, g.metric_type)} / {fmtVal(g.target_value, g.metric_type)}</span>
            </div>
          ))}
        </Card>
      )}

      {detail && edit && (
        <Modal
          wide
          title={detail.title}
          onClose={() => setDetail(null)}
          footer={
            <div className="detail-foot">
              <Button size="sm" onClick={saveEdit}>Save changes</Button>
              {detail.status === 'archived'
                ? <Button size="sm" variant="secondary" onClick={() => setStatus('active')}>Reopen</Button>
                : <Button size="sm" variant="secondary" onClick={() => setStatus('archived')}>Archive</Button>}
              <Button size="sm" variant="ghost" className="danger" onClick={deleteGoal}>Delete</Button>
            </div>
          }
        >
          <div className="goal-detail">
            <div className="gd-stat-row">
              <div className="gd-stat">
                <span className="gd-big">{fmtVal(detail.current, detail.metric_type)}</span>
                <span className="gd-sub">of {fmtVal(detail.target_value, detail.metric_type)} · {detail.progress_pct}%</span>
              </div>
              <div className="gd-stat">
                <span className={`pace-chip ${detail.pace_status}`}>{PACE_LABEL[detail.pace_status]}</span>
                <span className="gd-sub">{detail.days_remaining}d left in period</span>
              </div>
              {detail.recurring ? (
                <div className="gd-stat">
                  <span className="gd-big">🔥 {detail.streak}</span>
                  <span className="gd-sub">period streak</span>
                </div>
              ) : null}
            </div>
            <GoalBar goal={detail} />
            {detail.habit_id ? (
              <p className="goalx-fed">
                Fed by <b>{habitName(detail.habit_id) || 'a daily habit'}</b>.
                {' '}
                <button className="inline-link" onClick={() => detachHabit()}>Detach and log manually</button>
              </p>
            ) : (
              <ProgressControls
                goal={detail}
                onAdd={(n) => addProgress(detail.id, n)}
                onSet={(n) => setProgress(detail.id, n)}
              />
            )}

            {/* editable fields */}
            <div className="gd-edit">
              <label className="field"><span>Description</span>
                <Textarea rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
              </label>
              <div className="gd-edit-row">
                <label className="field"><span>Life area</span>
                  <Input list="dl-goal-cats" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })} />
                </label>
                <label className="field"><span>Target</span>
                  <Input type="number" min="1" value={edit.target_value} onChange={(e) => setEdit({ ...edit, target_value: e.target.value })} />
                </label>
                <label className="field checkbox-row f-recur">
                  <Checkbox checked={edit.recurring} onCheckedChange={(v) => setEdit({ ...edit, recurring: !!v })} />
                  <span>Recurring</span>
                </label>
              </div>
            </div>

            {/* per-period history (recurring) */}
            {detail.periods?.length > 0 && (
              <div className="gd-section">
                <div className="form-section">Period history</div>
                <div className="gd-periods">
                  {detail.periods.map((p) => (
                    <span key={p.period_start} className={'period-pill ' + (p.met ? 'met' : 'miss')} title={`${p.period_start} → ${p.period_end}`}>
                      {p.met ? '✓' : '✕'} {fmtVal(p.final_value, detail.metric_type)}/{fmtVal(p.target_value, detail.metric_type)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* manual progress timeline */}
            <div className="gd-section">
              <div className="form-section">Your log</div>
              {detail.timeline?.length ? (
                <ul className="gd-timeline">
                  {detail.timeline.map((t) => (
                    <li key={t.id}>
                      <span className="tl-when mono-sm muted">{t.occurred_at.slice(0, 16)}</span>
                      <span className="tl-what">
                        {t.event_type === 'goal.met'
                          ? '🎉 met'
                          : `${t.mode === 'set' ? 'set to' : '+'}${fmtVal(t.value, detail.metric_type)}`}
                        {t.note ? <em className="tl-note"> — {t.note}</em> : null}
                      </span>
                      {t.event_type === 'goal.progress' && (
                        <button className="tl-undo" title="Remove this point" onClick={() => undoProgress(detail.id, t.id)}>✕</button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : <p className="empty">No manual points yet — tap the day or log an amount above.</p>}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
