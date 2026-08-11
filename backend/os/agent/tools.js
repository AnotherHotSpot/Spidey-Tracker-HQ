// HQ/OS agent tools v1. Every tool: name, description, strict input schema,
// access classification, run(). `read` tools execute freely; `mutate` tools
// only execute after user confirmation (or when marked auto in os.toml —
// the kernel enforces that, not this file).
//
// Tools reuse HQ's shared business logic from backend/lib/ (spawnNextOccurrence,
// insertTx, checkBudgetAlert, the résumé functions) so the agent path and the UI
// path stay one code path. Every mutation here also flows through the same
// emit() hooks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db.js';
import { dateStr, timeStr, addDays, weekdayCode } from '../../lib/dates.js';
import { syncEventOccurrence, deleteEventOccurrences, generateForClass, deleteClassOccurrences } from '../../lib/occurrences.js';
import { recordTaskDone, recordActivity, removeActivity, refreshGoalStatuses } from '../../lib/activity.js';
import { markAttendance, attendanceRate } from '../../lib/attendance.js';
import { summary as productivitySummary, goalView, streakDays } from '../../lib/productivity.js';
import { dt } from '../../lib/scoring.js';
import { listInternships, setApplied as setInternshipApplied } from '../../lib/internships.js';
import { spawnNextOccurrence, deleteTask } from '../../lib/tasks.js';
import { createGoal, updateGoal, logProgress } from '../../lib/goals.js';
import { insertTx, checkBudgetAlert } from '../../lib/budget.js';
import { getNews, briefItems } from '../../lib/news.js';
import {
  getFullResume, resumeForAgent, listResumes, resolveResume, findItem, itemLabel,
  addItem, updateItem, deleteItem, setContact, applyResumeOps,
} from '../../lib/resume.js';
import { TEMPLATE_IDS } from '../../../lib/resume/schema.js';
import { rgba } from '../../../lib/resume/color.js';
import { emit } from '../events.js';
import { broadcast } from '../ws.js';
import { getOsConfig } from '../config.js';
import { previewWrite, applyWrite } from '../vault/writer.js';
import { SYSTEM_TOOLS } from './system-tools.js';

const strict = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function scheduleRange(range) {
  const today = dateStr();
  if (range === 'tomorrow') { const d = addDays(today, 1); return [d, d]; }
  if (range === 'week') return [today, addDays(today, 6)];
  return [today, today]; // 'today' default
}

const vaultNotConfigured = () =>
  'Vault not configured. Set vault.path in config/os.toml — vault search/read arrive fully in Phase 4.';

// Resolve "by name or id" inputs for tools the user drives by voice/text.
// Exact id wins; otherwise case-insensitive name match. Ambiguity is returned
// as an error listing candidates so the model can ask or pick precisely.
function resolveRow(table, { id, name }, nameCol = 'name') {
  if (id) {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    return row ? { row } : { error: `No ${table} row with id ${id}.` };
  }
  if (!name) return { error: `Provide ${table === 'people' ? 'person' : table} id or name.` };
  const rows = db.prepare(
    `SELECT * FROM ${table} WHERE LOWER(${nameCol}) LIKE LOWER(?) ORDER BY id LIMIT 6`
  ).all(`%${name}%`);
  if (!rows.length) return { error: `No ${table} match for “${name}”.` };
  const exact = rows.filter((r) => r[nameCol].toLowerCase() === name.toLowerCase());
  if (exact.length === 1) return { row: exact[0] };
  if (rows.length === 1) return { row: rows[0] };
  return {
    error: `Ambiguous “${name}” — candidates: ${rows.map((r) => `#${r.id} ${r[nameCol]}`).join(', ')}. Use the id.`,
  };
}

// Strict resolver for DESTRUCTIVE tools: exact id or EXACT name only —
// resolveRow's single-fuzzy-match fallback is fine for reads and updates but
// too loose to destroy data with ("Mike" must never delete "Mikey"). Near
// misses come back as candidates, never guesses.
function resolveExact(table, { id, name }, nameCol = 'name') {
  if (id) {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    return row ? { row } : { error: `No ${table} row with id ${id}.` };
  }
  if (!name) return { error: `Provide the ${table} id or exact ${nameCol}.` };
  const rows = db.prepare(
    `SELECT * FROM ${table} WHERE LOWER(${nameCol}) = LOWER(?) ORDER BY id`
  ).all(name);
  if (rows.length === 1) return { row: rows[0] };
  if (rows.length > 1) {
    return { error: `Ambiguous — ${rows.length} ${table} rows named “${name}” (${rows.map((r) => `#${r.id}`).join(', ')}). Use the id.` };
  }
  const near = db.prepare(
    `SELECT id, ${nameCol} FROM ${table} WHERE LOWER(${nameCol}) LIKE LOWER(?) ORDER BY id LIMIT 6`
  ).all(`%${name}%`);
  return {
    error: near.length
      ? `No ${table} named exactly “${name}”. Close matches: ${near.map((r) => `#${r.id} ${r[nameCol]}`).join(', ')}. Use the exact ${nameCol} or id.`
      : `No ${table} match for “${name}”.`,
  };
}

// "today" / "yesterday" / "tomorrow" / 'YYYY-MM-DD' → a date string. Spoken
// attendance is nearly always about today or yesterday, and the model should
// not have to do calendar arithmetic to say so.
export function normalizeAttendanceDate(input) {
  if (input == null || input === '') return { date: dateStr() };
  const s = String(input).trim().toLowerCase();
  if (s === 'today') return { date: dateStr() };
  if (s === 'yesterday') return { date: addDays(dateStr(), -1) };
  if (s === 'tomorrow') return { date: addDays(dateStr(), 1) };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { date: s };
  return { error: `Can't read “${input}” as a date. Use YYYY-MM-DD, or "today"/"yesterday".` };
}

// Find the meeting an attendance mark is about. An explicit occurrence_id wins
// (that is the appointment path, and what query_schedule hands back); otherwise
// it is a class name plus a date, which is how a person actually says it.
// A class that doesn't meet on the named date is an ERROR listing the dates it
// does meet — guessing the nearest one would silently record the wrong day.
export function resolveOccurrence({ occurrence_id, class_name, date }) {
  if (occurrence_id) {
    const row = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occurrence_id);
    return row ? { row } : { error: `No occurrence with id ${occurrence_id}.` };
  }
  if (!class_name) return { error: 'Say which class, or give an occurrence_id from query_schedule.' };

  const cls = resolveRow('classes', { name: class_name });
  if (cls.error) return { error: cls.error };

  const d = normalizeAttendanceDate(date);
  if (d.error) return { error: d.error };

  const row = db.prepare(
    `SELECT * FROM occurrences WHERE source_type = 'class' AND source_id = ? AND date = ?`
  ).get(cls.row.id, d.date);
  if (row) return { row };

  const near = db.prepare(
    `SELECT date FROM occurrences WHERE source_type = 'class' AND source_id = ?
      ORDER BY ABS(JULIANDAY(date) - JULIANDAY(?)) LIMIT 3`
  ).all(cls.row.id, d.date).map((r) => r.date).sort();
  return {
    error: near.length
      ? `${cls.row.name.trim()} doesn't meet on ${d.date} (it meets ${cls.row.days || 'on no set days'}). Nearest meetings: ${near.join(', ')}.`
      : `${cls.row.name.trim()} has no scheduled meetings — set its days and term dates first.`,
  };
}

// Comma-separated string → trimmed, de-blanked array (the codebase convention
// for list inputs the model fills, since the schema→zod bridge only carries
// scalars). e.g. "tasks, habits" → ['tasks','habits'].
const listOf = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);

// Expand a repeating event's dates: start date through repeat_until inclusive.
// Capped so a mis-parsed year can never flood the calendar. Pure — unit-tested.
export const REPEAT_CAP = 120;
export function expandRepeatDates(startDate, repeat, until, cap = REPEAT_CAP) {
  const dates = [];
  let d = startDate;
  let guard = 0;
  while (d <= until && dates.length < cap && guard < 2000) {
    if (repeat !== 'weekdays' || !['Sat', 'Sun'].includes(weekdayCode(d))) dates.push(d);
    d = addDays(d, repeat === 'weekly' ? 7 : 1);
    guard++;
  }
  return dates;
}

// ---- HQ windows the agent can open on screen (open_window) ------------------
// Keys are normalized (lowercase, alphanumerics only) so "Weekly Review",
// "weekly-review", and "review" all resolve. Values: the app route + the label
// spoken back. Exported for the test suite.
export const WINDOWS = (() => {
  const w = {};
  const add = (label, route, ...aliases) => {
    for (const a of [label, ...aliases]) w[a.toLowerCase().replace(/[^a-z0-9]/g, '')] = { path: route, label };
  };
  add('Today', '/', 'home', 'dashboard', 'main', 'overview');
  add('Calendar', '/calendar', 'schedule', 'events calendar');
  add('Classes', '/classes', 'school', 'courses');
  add('Tasks', '/tasks', 'todo', 'to do', 'todos');
  // v0.127.0 retired /people, /map, /habits and /review as routes. The SPOKEN
  // names survive as aliases and resolve to whatever absorbed them — asking for
  // "habits" has to land somewhere, and silently having no such window is a
  // worse answer than opening the page that now holds them.
  add('Budget', '/budget', 'money', 'finances', 'spending', 'expenses');
  add('Progress', '/goals', 'goals', 'habits', 'habit', 'targets');
  add('Insights', '/insights', 'productivity', 'stats', 'weekly review', 'review');
  // Both land on /osiris; the label is what gets spoken back, so "open my
  // contacts" and "open the map" each hear their own word repeated.
  add('Contacts', '/osiris', 'people', 'friends', 'address book');
  add('Spidey Map', '/osiris', 'osiris', 'map', 'places', 'world map');
  add('Resume', '/resume', 'résumé', 'cv');
  add('Internships', '/internships', 'jobs', 'applications');
  add('Jarvis', '/jarvis', 'face', 'full screen', 'fullscreen', 'you');
  add('Spidey Settings', '/os/fetchers', 'fetchers', 'your settings', 'agent settings', 'jarvis settings', 'ice settings');
  add('Settings', '/settings', 'preferences', 'config');
  add('Scanner', '/scanner');
  add('Music', '/music', 'player');
  add('Agent', '/os', 'os', 'hq os', 'agent console', 'chat');
  add('Brain', '/os/brain', 'memory', 'memories');
  add('Usage', '/os/usage');
  add('Events', '/os/events', 'event log', 'logs');
  return w;
})();

/** Resolve a spoken/typed window name to { path, label }, or null. Exported for tests. */
export function resolveWindow(name) {
  return WINDOWS[String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')] || null;
}

const WINDOW_LIST = [...new Set(Object.values(WINDOWS).map((w) => w.label))].join(', ');

// package.json version, read lazily once (self_status / self-awareness).
let hqVersion = null;
function getHqVersion() {
  if (hqVersion) return hqVersion;
  try {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    hqVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    hqVersion = 'unknown';
  }
  return hqVersion;
}

const habitStreak = (habitId) => {
  const hasLog = db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ? AND done = 1');
  let s = 0;
  let d = dateStr();
  if (!hasLog.get(habitId, d)) d = addDays(d, -1);
  while (hasLog.get(habitId, d)) { s++; d = addDays(d, -1); }
  return s;
};

export const TOOLS = [
  {
    name: 'query_schedule',
    access: 'read',
    description:
      'Get the class/appointment schedule (all calendar occurrences) for a range. ' +
      'Use for questions like "what is on my plate", "what classes do I have", "am I free".',
    input_schema: strict({
      range: {
        type: 'string',
        enum: ['today', 'tomorrow', 'week'],
        description: 'Which window to fetch. week = today through +6 days.',
      },
    }, ['range']),
    run({ range }) {
      const [start, end] = scheduleRange(range);
      const rows = db.prepare(
        `SELECT id, source_type, source_id, date, start_time, end_time, title, location,
                attendance_status
           FROM occurrences WHERE date BETWEEN ? AND ?
          ORDER BY date, COALESCE(start_time,'99:99')`
      ).all(start, end);
      return { range: [start, end], count: rows.length, occurrences: rows };
    },
  },

  {
    name: 'next_appointment',
    access: 'read',
    description:
      'Get the next upcoming appointment/event occurrence (not classes) from now onward.',
    input_schema: strict({}),
    run() {
      const row = db.prepare(
        `SELECT o.*, e.category, e.notes FROM occurrences o
           JOIN events e ON e.id = o.source_id
          WHERE o.source_type = 'event'
            AND (o.date > ? OR (o.date = ? AND COALESCE(o.start_time,'23:59') >= ?))
          ORDER BY o.date, COALESCE(o.start_time,'99:99') LIMIT 1`
      ).get(dateStr(), dateStr(), timeStr());
      return row || { none: true, note: 'No upcoming appointments.' };
    },
  },

  {
    name: 'list_tasks',
    access: 'read',
    description: 'List tasks. Filters: open, done, overdue, due_soon (next 48h), all.',
    input_schema: strict({
      filter: { type: 'string', enum: ['open', 'done', 'overdue', 'due_soon', 'all'] },
    }, ['filter']),
    run({ filter }) {
      const today = dateStr();
      const where = {
        open: `status = 'open'`,
        done: `status = 'done'`,
        overdue: `status = 'open' AND due_date IS NOT NULL AND substr(due_date,1,10) < '${today}'`,
        due_soon: `status = 'open' AND due_date IS NOT NULL AND substr(due_date,1,10) <= '${addDays(today, 2)}'`,
        all: '1=1',
      }[filter];
      const rows = db.prepare(
        `SELECT id, title, due_date, priority, status, repeat, notes FROM tasks
          WHERE ${where} ORDER BY COALESCE(due_date,'9999'), priority = 'high' DESC LIMIT 100`
      ).all();
      return { count: rows.length, tasks: rows };
    },
  },

  {
    name: 'create_task',
    access: 'mutate',
    description: 'Create a to-do task. due_date is optional (YYYY-MM-DD or YYYY-MM-DD HH:MM).',
    input_schema: strict({
      title: { type: 'string', description: 'What needs doing.' },
      due_date: { type: 'string', description: 'YYYY-MM-DD or YYYY-MM-DD HH:MM. Omit for no deadline.' },
      priority: { type: 'string', enum: ['low', 'med', 'high'] },
      repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'] },
      notes: { type: 'string' },
    }, ['title']),
    summarize: (i) =>
      `Create task “${i.title}”${i.due_date ? ` due ${i.due_date}` : ''}${i.priority ? ` · ${i.priority}` : ''}${i.repeat && i.repeat !== 'none' ? ` · repeats ${i.repeat}` : ''}`,
    run(i) {
      const id = db.prepare(
        `INSERT INTO tasks (title, due_date, priority, repeat, notes) VALUES (?,?,?,?,?)`
      ).run(i.title, i.due_date ?? null, i.priority ?? 'med', i.repeat ?? 'none', i.notes ?? null).lastInsertRowid;
      emit({
        source: 'tasks', kind: 'task.created', actor: 'agent',
        ref: { type: 'task', id },
        payload: { title: i.title, due_date: i.due_date ?? null, priority: i.priority ?? 'med' },
      });
      return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    },
  },

  {
    name: 'complete_task',
    access: 'mutate',
    description: 'Mark a task done (spawns the next occurrence for repeating tasks).',
    input_schema: strict({
      task_id: { type: 'integer', description: 'The task id (from list_tasks).' },
    }, ['task_id']),
    summarize(i) {
      const t = db.prepare('SELECT title FROM tasks WHERE id = ?').get(i.task_id);
      return `Complete task ${t ? `“${t.title}”` : `#${i.task_id}`}`;
    },
    run({ task_id }) {
      const cur = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task_id);
      if (!cur) return { error: `No task with id ${task_id}.` };
      if (cur.status === 'done') return { ok: true, note: 'Already done.', task: cur };
      db.prepare(`UPDATE tasks SET status='done', completed_at=? WHERE id=?`)
        .run(new Date().toISOString(), task_id);
      const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task_id);
      spawnNextOccurrence(updated);
      recordTaskDone(updated); // funnels to activity + os_events (actor default fine: agent acted for user)
      return { ok: true, task: updated };
    },
  },

  {
    name: 'delete_task',
    access: 'mutate',
    description:
      'Delete a task outright (use complete_task to finish one instead). Pass task_id from list_tasks, ' +
      'or the exact task title.',
    input_schema: strict({
      task_id: { type: 'integer', description: 'The task id (from list_tasks).' },
      title: { type: 'string', description: 'Exact task title (case-insensitive) when the id is unknown.' },
    }),
    summarize(i) {
      if (i.task_id) {
        const t = db.prepare('SELECT title FROM tasks WHERE id = ?').get(i.task_id);
        return `Delete task ${t ? `“${t.title}”` : `#${i.task_id}`}`;
      }
      return `Delete task “${i.title}”`;
    },
    run(i) {
      if (!i.task_id && !i.title) return { error: 'Provide task_id or the exact title.' };
      const r = resolveExact('tasks', i.task_id ? { id: i.task_id } : { name: i.title }, 'title');
      if (r.error) return { error: r.error };
      const gone = deleteTask(r.row.id); // emits task.deleted
      return { ok: true, deleted: gone.title, was: gone.status };
    },
  },

  {
    name: 'create_event',
    access: 'mutate',
    description:
      'Create a calendar event/appointment. datetime_start is "YYYY-MM-DD HH:MM" local time. ' +
      'For a REPEATING event (daily/weekly/weekdays until a date), set repeat + repeat_until in ' +
      'THIS ONE CALL — the whole series is created under a single confirmation. Never create the ' +
      'occurrences of a series one call at a time.',
    input_schema: strict({
      title: { type: 'string' },
      datetime_start: { type: 'string', description: 'First (or only) occurrence, YYYY-MM-DD HH:MM' },
      datetime_end: { type: 'string', description: 'YYYY-MM-DD HH:MM' },
      location: { type: 'string' },
      category: { type: 'string', enum: ['medical', 'academic', 'personal', 'work'] },
      notes: { type: 'string' },
      repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'weekdays'], description: 'Series cadence. weekdays = Mon–Fri.' },
      repeat_until: { type: 'string', description: 'Last date of the series, YYYY-MM-DD (inclusive). Required when repeat is set.' },
    }, ['title', 'datetime_start']),
    summarize(i) {
      const base = `“${i.title}” at ${i.datetime_start}${i.location ? ` · ${i.location}` : ''}`;
      if (!i.repeat || i.repeat === 'none' || !i.repeat_until) {
        return `Create ${i.category || 'personal'} event ${base}`;
      }
      const n = expandRepeatDates(i.datetime_start.slice(0, 10), i.repeat, i.repeat_until).length;
      return `Create ${n} ${i.repeat} ${i.category || 'personal'} events ${base} through ${i.repeat_until}`;
    },
    run(i) {
      const repeating = i.repeat && i.repeat !== 'none';
      if (repeating && !i.repeat_until) {
        return { error: 'repeat is set but repeat_until is missing — provide the series end date (YYYY-MM-DD).' };
      }
      const startDate = i.datetime_start.slice(0, 10);
      if (repeating && i.repeat_until < startDate) {
        return { error: `repeat_until ${i.repeat_until} is before the start date ${startDate}.` };
      }
      const dates = repeating ? expandRepeatDates(startDate, i.repeat, i.repeat_until) : [startDate];
      if (!dates.length) return { error: 'The repeat range contains no dates (weekdays-only range on a weekend?).' };
      const startTime = i.datetime_start.slice(10); // ' HH:MM' or ''
      const endTime = i.datetime_end ? i.datetime_end.slice(10) : null;
      const insert = db.prepare(
        `INSERT INTO events (title, datetime_start, datetime_end, location, category, notes)
         VALUES (?,?,?,?,?,?)`
      );
      const ids = [];
      for (const d of dates) {
        const id = insert.run(
          i.title, `${d}${startTime}`, endTime ? `${d}${endTime}` : null,
          i.location ?? null, i.category ?? 'personal', i.notes ?? null
        ).lastInsertRowid;
        syncEventOccurrence(id);
        ids.push(id);
      }
      emit({
        source: 'events', kind: 'event.created', actor: 'agent',
        ref: { type: 'event', id: ids[0] },
        payload: {
          title: i.title, datetime_start: i.datetime_start, category: i.category ?? 'personal',
          ...(ids.length > 1 ? { series_count: ids.length, repeat: i.repeat, repeat_until: i.repeat_until } : {}),
        },
      });
      if (ids.length === 1) return db.prepare('SELECT * FROM events WHERE id = ?').get(ids[0]);
      return {
        ok: true, series: true, count: ids.length,
        first: `${dates[0]}${startTime}`, last: `${dates[dates.length - 1]}${startTime}`,
        capped: dates.length >= REPEAT_CAP ? `capped at ${REPEAT_CAP} occurrences` : undefined,
      };
    },
  },

  {
    name: 'create_appointment',
    access: 'mutate',
    description:
      'Create an appointment (a medical/personal event). Same as create_event but defaults category to medical — use for doctor/dentist/etc.',
    input_schema: strict({
      title: { type: 'string' },
      datetime_start: { type: 'string', description: 'YYYY-MM-DD HH:MM' },
      datetime_end: { type: 'string', description: 'YYYY-MM-DD HH:MM' },
      location: { type: 'string' },
      notes: { type: 'string' },
    }, ['title', 'datetime_start']),
    summarize: (i) => `Create appointment “${i.title}” at ${i.datetime_start}${i.location ? ` · ${i.location}` : ''}`,
    run(i) {
      return TOOLS.find((t) => t.name === 'create_event').run({ ...i, category: 'medical' });
    },
  },

  {
    name: 'delete_event',
    access: 'mutate',
    description:
      'Delete calendar events/appointments. Either pass event_id for one exact event, or pass title ' +
      '(exact, case-insensitive) to delete every event with that title — optionally bounded by ' +
      'from_date/to_date (YYYY-MM-DD, inclusive) to remove part of a series. Deleting by title with no ' +
      'date bounds removes the WHOLE series.',
    input_schema: strict({
      event_id: { type: 'integer', description: 'One event to delete (source_id from query_schedule when source_type=event, or next_appointment).' },
      title: { type: 'string', description: 'Exact event title (case-insensitive). All matching events in the date bounds are deleted.' },
      from_date: { type: 'string', description: 'YYYY-MM-DD — only delete events on/after this date (title mode).' },
      to_date: { type: 'string', description: 'YYYY-MM-DD — only delete events on/before this date (title mode).' },
    }),
    summarize(i) {
      if (i.event_id) {
        const e = db.prepare('SELECT title, datetime_start FROM events WHERE id = ?').get(i.event_id);
        return e ? `Delete event “${e.title}” at ${e.datetime_start}` : `Delete event #${i.event_id}`;
      }
      const range = i.from_date || i.to_date
        ? ` (${i.from_date || 'start'} – ${i.to_date || 'end'})` : '';
      return `Delete all events titled “${i.title}”${range}`;
    },
    run(i) {
      let rows;
      if (i.event_id) {
        const e = db.prepare('SELECT * FROM events WHERE id = ?').get(i.event_id);
        if (!e) return { error: `No event with id ${i.event_id}.` };
        rows = [e];
      } else if (i.title) {
        // Exact title match only — a substring here could silently wipe
        // unrelated events. Near-misses are reported back, never guessed.
        rows = db.prepare(
          `SELECT * FROM events WHERE LOWER(title) = LOWER(?)
             AND (? IS NULL OR substr(datetime_start, 1, 10) >= ?)
             AND (? IS NULL OR substr(datetime_start, 1, 10) <= ?)
            ORDER BY datetime_start`
        ).all(i.title, i.from_date ?? null, i.from_date ?? null, i.to_date ?? null, i.to_date ?? null);
        if (!rows.length) {
          const near = db.prepare(
            'SELECT DISTINCT title FROM events WHERE LOWER(title) LIKE LOWER(?) LIMIT 6'
          ).all(`%${i.title}%`).map((r) => r.title);
          return {
            error: near.length
              ? `No events titled exactly “${i.title}”. Close matches: ${near.map((t) => `“${t}”`).join(', ')}. Use the exact title.`
              : `No events titled “${i.title}”${i.from_date || i.to_date ? ' in that date range' : ''}.`,
          };
        }
      } else {
        return { error: 'Provide event_id, or title (optionally with from_date/to_date).' };
      }
      for (const e of rows) {
        deleteEventOccurrences(e.id);
        db.prepare('DELETE FROM events WHERE id = ?').run(e.id);
        emit({
          source: 'events', kind: 'event.deleted', actor: 'agent',
          ref: { type: 'event', id: e.id },
          payload: { title: e.title, datetime_start: e.datetime_start },
        });
      }
      return {
        ok: true, deleted: rows.length,
        first: rows[0].datetime_start, last: rows[rows.length - 1].datetime_start,
        title: rows[0].title,
      };
    },
  },

  {
    name: 'reschedule_event',
    access: 'mutate',
    description: 'Move an existing event/appointment to a new datetime.',
    input_schema: strict({
      event_id: { type: 'integer', description: 'The event id (from next_appointment or query_schedule source_id when source_type=event).' },
      datetime_start: { type: 'string', description: 'New start, YYYY-MM-DD HH:MM' },
      datetime_end: { type: 'string', description: 'New end, YYYY-MM-DD HH:MM' },
    }, ['event_id', 'datetime_start']),
    summarize(i) {
      const e = db.prepare('SELECT title, datetime_start FROM events WHERE id = ?').get(i.event_id);
      return e
        ? `Reschedule “${e.title}” from ${e.datetime_start} to ${i.datetime_start}`
        : `Reschedule event #${i.event_id} to ${i.datetime_start}`;
    },
    run({ event_id, datetime_start, datetime_end }) {
      const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(event_id);
      if (!existing) return { error: `No event with id ${event_id}.` };
      db.prepare('UPDATE events SET datetime_start = ?, datetime_end = ? WHERE id = ?')
        .run(datetime_start, datetime_end ?? null, event_id);
      syncEventOccurrence(event_id);
      emit({
        source: 'events', kind: 'event.rescheduled', actor: 'agent',
        ref: { type: 'event', id: event_id },
        payload: { title: existing.title, from: existing.datetime_start, to: datetime_start },
      });
      return db.prepare('SELECT * FROM events WHERE id = ?').get(event_id);
    },
  },

  {
    name: 'query_budget',
    access: 'read',
    description:
      'Get budget status: spend per category vs monthly limits. range is a month like 2026-07; omit category for all categories.',
    input_schema: strict({
      category: { type: 'string' },
      range: { type: 'string', description: 'Month, YYYY-MM. Defaults to the current month.' },
    }),
    run({ category, range }) {
      const month = range || dateStr().slice(0, 7);
      const spent = db.prepare(
        `SELECT category, SUM(amount) spent FROM transactions
          WHERE type='expense' AND substr(date,1,7)=? ${category ? 'AND category = ?' : ''}
          GROUP BY category`
      ).all(...(category ? [month, category] : [month]));
      const budgets = db.prepare(
        `SELECT category, limit_amount FROM budgets WHERE month = ? ${category ? 'AND category = ?' : ''}`
      ).all(...(category ? [month, category] : [month]));
      const limits = Object.fromEntries(budgets.map((b) => [b.category, b.limit_amount]));
      return {
        month,
        categories: spent.map((s) => ({
          category: s.category,
          spent: Math.round(s.spent * 100) / 100,
          limit: limits[s.category] ?? null,
          pct: limits[s.category] ? Math.round((s.spent / limits[s.category]) * 100) : null,
        })),
        budgets_without_spend: budgets.filter((b) => !spent.some((s) => s.category === b.category)),
      };
    },
  },

  {
    name: 'log_expense',
    access: 'mutate',
    description: 'Record an expense. Amount is positive dollars; date defaults to today.',
    input_schema: strict({
      amount: { type: 'number', description: 'Positive dollar amount, e.g. 14.50' },
      category: { type: 'string', description: 'Budget category, e.g. Food. Defaults to Uncategorized.' },
      note: { type: 'string' },
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
    }, ['amount']),
    summarize: (i) => `Log $${Number(i.amount).toFixed(2)} expense${i.category ? ` · ${i.category}` : ''}${i.note ? ` (${i.note})` : ''}`,
    run(i) {
      const tx = { date: i.date || dateStr(), amount: i.amount, type: 'expense',
                   category: i.category || 'Uncategorized', note: i.note || null };
      const id = insertTx(tx);
      const row = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
      checkBudgetAlert(row);
      // Same funnel as the UI route: the productivity entry (was missing here —
      // agent-logged expenses never scored) plus the audit event.
      recordActivity({
        source: 'budget', event_type: 'budget.entry_logged', entity_id: id,
        metadata: { amount: row.amount, category: row.category, type: row.type },
      });
      emit({
        source: 'budget', kind: 'budget.expense_logged', actor: 'agent',
        ref: { type: 'transaction', id },
        payload: { amount: row.amount, category: row.category, note: row.note },
      });
      return row;
    },
  },

  {
    name: 'search_vault',
    access: 'read',
    description:
      'Search the user\'s Obsidian vault (their deliberate notes — projects, people, ideas). ' +
      'Hybrid semantic + keyword retrieval; each hit includes its one-hop linked neighborhood. ' +
      'Use when a question touches something the user may have written down.',
    input_schema: strict({ query: { type: 'string' } }, ['query']),
    async run({ query }) {
      const path = getOsConfig().vault.path;
      if (!path) return { results: [], note: vaultNotConfigured() };
      const { searchWithNeighborhood } = await import('../vault/search.js');
      const results = await searchWithNeighborhood(query, 5);
      return { count: results.length, results };
    },
  },

  {
    name: 'read_note',
    access: 'read',
    description:
      'Read a vault note by its vault-relative path (from search_vault results). Returns frontmatter and body.',
    input_schema: strict({ path: { type: 'string' } }, ['path']),
    async run({ path: rel }) {
      const vault = getOsConfig().vault.path;
      if (!vault) return { content: null, note: vaultNotConfigured() };
      const { readFileSync, existsSync } = await import('node:fs');
      const path = await import('node:path');
      const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
      const abs = path.resolve(vault, clean);
      if (!abs.startsWith(path.resolve(vault) + path.sep)) {
        return { error: 'Path escapes the vault.' };
      }
      if (!existsSync(abs)) return { error: `No note at ${clean}.` };
      const raw = readFileSync(abs, 'utf8');
      const { neighbors } = await import('../vault/search.js');
      return {
        path: clean,
        content: raw.length > 12000 ? raw.slice(0, 12000) + '\n…(truncated)' : raw,
        neighbors: neighbors(clean),
      };
    },
  },

  {
    name: 'write_note',
    access: 'mutate',
    description:
      'Create or append to a note in the vault — ONLY inside the HQ/ folder (e.g. HQ/Captures/idea.md). ' +
      'Existing non-HQ notes can never be modified. The user sees a diff before anything is written.',
    input_schema: strict({
      path: { type: 'string', description: 'Vault-relative path under HQ/, ending in .md' },
      content: { type: 'string', description: 'Markdown content to write or append.' },
      mode: { type: 'string', enum: ['create', 'append'] },
    }, ['path', 'content']),
    summarize(i) {
      try {
        const p = previewWrite({ relPath: i.path, content: i.content, mode: i.mode ?? 'create' });
        const diff = p.diff.split('\n').slice(0, 14).join('\n');
        return `${p.action === 'append' ? 'Append to' : 'Write'} vault note ${p.rel}:\n${diff}${p.diff.split('\n').length > 14 ? '\n…' : ''}`;
      } catch (e) {
        return `Write vault note ${i.path} — ⚠ ${e.message}`;
      }
    },
    run(i) {
      try {
        return applyWrite({ relPath: i.path, content: i.content, mode: i.mode ?? 'create' });
      } catch (e) {
        return { error: e.message };
      }
    },
  },

  {
    name: 'capture_note',
    access: 'mutate',
    description:
      'Capture a quick thought/dictation the user wants remembered ("note that...") into HQ/Captures/ ' +
      'as a timestamped, inbox-flagged note. Use for anything said that is a note, not a command.',
    input_schema: strict({
      text: { type: 'string', description: 'The thought to capture, cleaned up lightly.' },
      title: { type: 'string', description: 'Optional short title (3-6 words).' },
    }, ['text']),
    summarize: (i) => `Capture note${i.title ? ` “${i.title}”` : ''}: ${i.text.slice(0, 120)}${i.text.length > 120 ? '…' : ''}`,
    run(i) {
      const now = new Date();
      const stamp = `${dateStr(now)} ${timeStr(now)}`;
      const slug = (i.title || i.text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'capture';
      const rel = `HQ/Captures/${dateStr(now)}-${slug}.md`;
      const content = [
        '---', 'source: hq-os', `generated: ${dateStr(now)}T${timeStr(now)}:00`,
        'generator: capture', 'review: pending', 'tags: [hq/generated, hq/capture, inbox]',
        '---', '',
        `# ${i.title || 'Capture'}`, '', i.text.trim(), '',
        `*Captured by [[HQ]] · ${stamp}*`, '',
      ].join('\n');
      try {
        return applyWrite({ relPath: rel, content, mode: 'create' });
      } catch (e) {
        return { error: e.message };
      }
    },
  },

  {
    name: 'write_daily_brief',
    access: 'mutate',
    description:
      'Generate and write today\'s morning brief to HQ/Daily/ in the vault (schedule, tasks, budget flags, synthesis). ' +
      'Use when the user asks for their brief to be saved/written to the vault.',
    input_schema: strict({
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
    }),
    summarize: (i) => `Write the daily brief to the vault (HQ/Daily/${i.date || dateStr()}.md)`,
    async run(i) {
      // Dynamic import: brief.js -> llm/client.js -> tools.js would be a cycle.
      const { writeBrief } = await import('../vault/brief.js');
      try {
        const b = await writeBrief(i.date || undefined);
        return { ok: true, path: b.path };
      } catch (e) {
        return { error: e.message };
      }
    },
  },

  {
    name: 'recall',
    access: 'read',
    description:
      'Search HQ\'s long-term memory (the brain) — durable facts and behavioral patterns HQ has learned about the user. ' +
      'Use when a question depends on what HQ knows about the user\'s habits, preferences, or routines.',
    input_schema: strict({ query: { type: 'string' } }, ['query']),
    async run({ query }) {
      const { recall } = await import('../brain/retrieve.js');
      const memories = await recall(query, 6);
      return { count: memories.length, memories };
    },
  },

  {
    name: 'research',
    access: 'read',
    description:
      'Look something up on the web. Runs a sandboxed research sub-agent (the Scout) that browses for you and ' +
      'returns facts with sources — it cannot touch your data or computer, and using it does NOT lock your system ' +
      'access. Use for current events or external information the user\'s own data can\'t answer. Cite the sources it returns.',
    input_schema: strict({ query: { type: 'string', description: 'What to look up.' } }, ['query']),
    async run({ query }) {
      const { research } = await import('./scout.js');
      return research(query);
    },
  },

  {
    name: 'world_news',
    access: 'read',
    description:
      'World-news headlines — the SAME feed the Today dashboard shows (BBC, Guardian, NPR, Al Jazeera), read from ' +
      'HQ\'s local cache, so it returns instantly. Use it for "what is going on in the world", "any news", "catch me up": ' +
      'prefer it over research for a general news check. It returns headlines and a one-line gist each, for a quick ' +
      'overview — use research instead when the user wants depth on one specific story.',
    input_schema: strict({
      topic: {
        type: 'string',
        description: 'Optional keyword filter (e.g. "ukraine", "markets"). Omit for the general rundown.',
      },
      limit: { type: 'integer', description: 'How many headlines to return (default 12, max 24).' },
    }),
    async run({ topic, limit }) {
      // Past ~45 min the headlines are old enough that the user would notice,
      // so wait (briefly) for a refresh rather than reading them as current.
      // Under that, this is a pure cache hit — no network on the answer path.
      const { items, fetched_at } = await getNews({ maxAgeMs: 45 * 60 * 1000, waitMs: 3500 });
      if (!items.length) {
        return { count: 0, headlines: [], note: 'No headlines cached — the news feeds are unreachable (offline?).' };
      }
      const headlines = briefItems(items, { topic, limit: limit ?? 12 });
      if (!headlines.length) {
        return { count: 0, headlines: [], note: `Nothing in the current headlines matches “${topic}”.` };
      }
      return {
        count: headlines.length,
        as_of_minutes_ago: fetched_at ? Math.round((Date.now() - fetched_at) / 60000) : null,
        sources: [...new Set(headlines.map((h) => h.source))].join(', '),
        headlines,
      };
    },
  },

  // ---- habits ---------------------------------------------------------------

  {
    name: 'list_habits',
    access: 'read',
    description: 'List active habits with today\'s status, current streak, and the last 7 days.',
    input_schema: strict({}),
    run() {
      const t = dateStr();
      const hasLog = db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ? AND done = 1');
      const last7 = Array.from({ length: 7 }, (_, i) => addDays(t, -(6 - i)));
      const habits = db.prepare('SELECT id, name FROM habits WHERE active = 1 ORDER BY id').all()
        .map((h) => ({
          id: h.id, name: h.name,
          done_today: !!hasLog.get(h.id, t),
          streak: habitStreak(h.id),
          last7: last7.map((d) => (hasLog.get(h.id, d) ? 1 : 0)).join(''),
        }));
      return { count: habits.length, habits };
    },
  },

  {
    name: 'create_habit',
    access: 'mutate',
    description: 'Create a new habit to track. Use before set_habit when the habit does not exist yet.',
    input_schema: strict({ name: { type: 'string' } }, ['name']),
    summarize: (i) => `Create habit “${i.name}”`,
    run(i) {
      const dup = db.prepare('SELECT id, name FROM habits WHERE LOWER(name) = LOWER(?) AND active = 1').get(i.name);
      if (dup) return { error: `Habit “${dup.name}” already exists (#${dup.id}).` };
      const id = db.prepare('INSERT INTO habits (name) VALUES (?)').run(i.name).lastInsertRowid;
      emit({
        source: 'habits', kind: 'habit.created', actor: 'agent',
        ref: { type: 'habit', id }, payload: { name: i.name },
      });
      return db.prepare('SELECT id, name FROM habits WHERE id = ?').get(id);
    },
  },

  {
    name: 'set_habit',
    access: 'mutate',
    description:
      'Mark a habit done or not-done for a date (defaults to today). Same funnel as tapping it in the UI (productivity score updates).',
    input_schema: strict({
      habit: { type: 'string', description: 'Habit name (or numeric id as a string).' },
      done: { type: 'boolean', description: 'true = mark done, false = un-mark.' },
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
    }, ['habit', 'done']),
    summarize(i) {
      const r = resolveRow('habits', /^\d+$/.test(i.habit) ? { id: Number(i.habit) } : { name: i.habit });
      const label = r.row ? `“${r.row.name}”` : `“${i.habit}”`;
      return `${i.done ? 'Mark' : 'Un-mark'} habit ${label} ${i.done ? 'done' : ''} for ${i.date || dateStr()}`.replace(/\s+/g, ' ');
    },
    run(i) {
      const r = resolveRow('habits', /^\d+$/.test(i.habit) ? { id: Number(i.habit) } : { name: i.habit });
      if (r.error) return { error: r.error };
      const habit = r.row;
      const date = i.date || dateStr();
      const existing = db.prepare('SELECT 1 FROM habit_logs WHERE habit_id = ? AND date = ?').get(habit.id, date);
      const dedupe = `habits:habit.checked:${habit.id}:${date}`;
      if (i.done && !existing) {
        db.prepare('INSERT INTO habit_logs (habit_id, date, done) VALUES (?, ?, 1)').run(habit.id, date);
        recordActivity({
          source: 'habits', event_type: 'habit.checked', entity_id: habit.id,
          occurred_at: `${date} 12:00:00`, metadata: { date, name: habit.name }, dedupe_key: dedupe,
        });
      } else if (!i.done && existing) {
        db.prepare('DELETE FROM habit_logs WHERE habit_id = ? AND date = ?').run(habit.id, date);
        removeActivity(dedupe);
      }
      return { ok: true, habit: habit.name, date, done: i.done, streak: habitStreak(habit.id) };
    },
  },

  {
    name: 'delete_habit',
    access: 'mutate',
    description: 'Delete a habit and its whole check-off history. Pass the exact habit name or its id.',
    input_schema: strict({
      habit: { type: 'string', description: 'Exact habit name (or numeric id as a string).' },
    }, ['habit']),
    summarize(i) {
      const r = resolveExact('habits', /^\d+$/.test(i.habit) ? { id: Number(i.habit) } : { name: i.habit });
      return `Delete habit ${r.row ? `“${r.row.name}”` : `“${i.habit}”`} and its history`;
    },
    run(i) {
      const r = resolveExact('habits', /^\d+$/.test(i.habit) ? { id: Number(i.habit) } : { name: i.habit });
      if (r.error) return { error: r.error };
      db.prepare('DELETE FROM habits WHERE id = ?').run(r.row.id); // habit_logs cascade
      emit({
        source: 'habits', kind: 'habit.deleted', actor: 'agent',
        ref: { type: 'habit', id: r.row.id }, payload: { name: r.row.name },
      });
      return { ok: true, deleted: r.row.name };
    },
  },

  // ---- people / CRM -----------------------------------------------------------

  {
    name: 'search_people',
    access: 'read',
    description:
      'Search the user\'s people (personal CRM) by name, tag, or trait. Empty query lists everyone. ' +
      'Returns ids for use with get_person / log_interaction.',
    input_schema: strict({ query: { type: 'string', description: 'Name fragment, tag, or trait. Omit to list all.' } }),
    run({ query }) {
      const rows = query
        ? db.prepare(
            `SELECT id, name, nickname, tags, traits, birthday, location FROM people
              WHERE LOWER(name) LIKE LOWER(?) OR LOWER(COALESCE(nickname,'')) LIKE LOWER(?)
                 OR LOWER(COALESCE(tags,'')) LIKE LOWER(?) OR LOWER(COALESCE(traits,'')) LIKE LOWER(?)
              ORDER BY name LIMIT 30`
          ).all(...Array(4).fill(`%${query}%`))
        : db.prepare('SELECT id, name, nickname, tags, traits, birthday, location FROM people ORDER BY name LIMIT 100').all();
      return { count: rows.length, people: rows };
    },
  },

  {
    name: 'get_person',
    access: 'read',
    description:
      'Full profile for one person: bio fields, traits, groups (with role/notes), connections, and recent interactions.',
    input_schema: strict({
      person: { type: 'string', description: 'Person name (or numeric id as a string).' },
    }, ['person']),
    run({ person }) {
      const r = resolveRow('people', /^\d+$/.test(person) ? { id: Number(person) } : { name: person });
      if (r.error) return { error: r.error };
      const p = r.row;
      const groups = db.prepare(
        `SELECT g.name, gm.group_role, gm.group_notes FROM group_members gm JOIN groups g ON g.id = gm.group_id
          WHERE gm.person_id = ?`
      ).all(p.id);
      const connections = db.prepare(
        `SELECT CASE WHEN c.person_a = ? THEN pb.name ELSE pa.name END AS name, c.relationship
           FROM connections c
           JOIN people pa ON pa.id = c.person_a JOIN people pb ON pb.id = c.person_b
          WHERE c.person_a = ? OR c.person_b = ?`
      ).all(p.id, p.id, p.id);
      const interactions = db.prepare(
        'SELECT date, kind, body FROM interactions WHERE person_id = ? ORDER BY COALESCE(date, created_at) DESC LIMIT 6'
      ).all(p.id);
      const { pos_x, pos_y, ...bio } = p;
      return { person: bio, groups, connections, recent_interactions: interactions };
    },
  },

  {
    name: 'upcoming_birthdays',
    access: 'read',
    description: 'Birthdays coming up within N days (default 30), with turning-age when the birth year is known.',
    input_schema: strict({ days: { type: 'integer', description: '1–366, default 30.' } }),
    run({ days }) {
      const win = Math.min(Math.max(days || 30, 1), 366);
      const today = dateStr();
      const out = [];
      for (const p of db.prepare('SELECT id, name, birthday FROM people WHERE birthday IS NOT NULL').all()) {
        const m = String(p.birthday).match(/(\d{4}|\?{0,4})?-?(\d{2})-(\d{2})$/);
        if (!m) continue;
        const [y] = [m[1]];
        let next = `${today.slice(0, 4)}-${m[2]}-${m[3]}`;
        if (next < today) next = `${Number(today.slice(0, 4)) + 1}-${m[2]}-${m[3]}`;
        const dDays = Math.round((new Date(next) - new Date(today)) / 86400000);
        if (dDays <= win) {
          out.push({
            name: p.name, date: next, in_days: dDays,
            turns: y && /^\d{4}$/.test(y) ? Number(next.slice(0, 4)) - Number(y) : null,
          });
        }
      }
      out.sort((a, b) => a.in_days - b.in_days);
      return { window_days: win, count: out.length, birthdays: out };
    },
  },

  {
    name: 'log_interaction',
    access: 'mutate',
    description:
      'Record an interaction with a person (a note, something they said, a call, a meetup). Keeps the CRM current.',
    input_schema: strict({
      person: { type: 'string', description: 'Person name (or numeric id as a string).' },
      body: { type: 'string', description: 'What happened / what was said.' },
      kind: { type: 'string', enum: ['note', 'said', 'met', 'call', 'message'] },
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
    }, ['person', 'body']),
    summarize(i) {
      const r = resolveRow('people', /^\d+$/.test(i.person) ? { id: Number(i.person) } : { name: i.person });
      return `Log ${i.kind || 'note'} for ${r.row ? r.row.name : `“${i.person}”`}: ${i.body.slice(0, 100)}${i.body.length > 100 ? '…' : ''}`;
    },
    run(i) {
      const r = resolveRow('people', /^\d+$/.test(i.person) ? { id: Number(i.person) } : { name: i.person });
      if (r.error) return { error: r.error };
      const id = db.prepare('INSERT INTO interactions (person_id, date, kind, body) VALUES (?,?,?,?)')
        .run(r.row.id, i.date || dateStr(), i.kind || 'note', i.body).lastInsertRowid;
      emit({
        source: 'people', kind: 'person.interaction_logged', actor: 'agent',
        ref: { type: 'interaction', id },
        payload: { person: r.row.name, kind: i.kind || 'note' },
      });
      return db.prepare('SELECT * FROM interactions WHERE id = ?').get(id);
    },
  },

  {
    name: 'add_person',
    access: 'mutate',
    description: 'Add a new person to the CRM. Only name is required.',
    input_schema: strict({
      name: { type: 'string' },
      nickname: { type: 'string' },
      how_met: { type: 'string' },
      location: { type: 'string' },
      tags: { type: 'string', description: 'Comma-separated, e.g. "friend,gym".' },
      traits: { type: 'string', description: 'Comma-separated personality traits.' },
      birthday: { type: 'string', description: 'YYYY-MM-DD or MM-DD.' },
      notes: { type: 'string' },
    }, ['name']),
    summarize: (i) => `Add person “${i.name}”${i.tags ? ` · ${i.tags}` : ''}${i.how_met ? ` (met: ${i.how_met})` : ''}`,
    run(i) {
      const dup = db.prepare('SELECT id, name FROM people WHERE LOWER(name) = LOWER(?)').get(i.name);
      if (dup) return { error: `“${dup.name}” already exists (#${dup.id}). Use log_interaction or get_person.` };
      const id = db.prepare(
        `INSERT INTO people (name, nickname, how_met, location, tags, traits, birthday, notes)
         VALUES (?,?,?,?,?,?,?,?)`
      ).run(i.name, i.nickname ?? null, i.how_met ?? null, i.location ?? null,
            i.tags ?? null, i.traits ?? null, i.birthday ?? null, i.notes ?? null).lastInsertRowid;
      emit({
        source: 'people', kind: 'person.created', actor: 'agent',
        ref: { type: 'person', id }, payload: { name: i.name },
      });
      return db.prepare('SELECT * FROM people WHERE id = ?').get(id);
    },
  },

  {
    name: 'delete_person',
    access: 'mutate',
    description:
      'Remove a person from the CRM entirely — their interactions, connections, and group memberships ' +
      'go with them. Exact name (or id from search_people); ambiguous names come back as candidates.',
    input_schema: strict({
      person: { type: 'string', description: 'Exact person name (or numeric id as a string).' },
    }, ['person']),
    summarize(i) {
      const r = resolveExact('people', /^\d+$/.test(i.person) ? { id: Number(i.person) } : { name: i.person });
      return `Delete person ${r.row ? `“${r.row.name}”` : `“${i.person}”`} and their history`;
    },
    run(i) {
      const r = resolveExact('people', /^\d+$/.test(i.person) ? { id: Number(i.person) } : { name: i.person });
      if (r.error) return { error: r.error };
      db.prepare('DELETE FROM people WHERE id = ?').run(r.row.id); // interactions/connections/groups cascade
      emit({
        source: 'people', kind: 'person.deleted', actor: 'agent',
        ref: { type: 'person', id: r.row.id }, payload: { name: r.row.name },
      });
      return { ok: true, deleted: r.row.name };
    },
  },

  // ---- attendance --------------------------------------------------------------

  {
    name: 'mark_attendance',
    access: 'mutate',
    description:
      'Record whether the user attended a class (or appointment). Drive it the way they say it — ' +
      'class_name + date ("web programming", "today"); occurrence_id is only for appointments or ' +
      'when query_schedule already handed you one. status "clear" un-marks something recorded by ' +
      'mistake. NOTE: marking a CLASS missed queues an absence email for review; clearing that ' +
      'mark cancels the queued email.',
    input_schema: strict({
      class_name: {
        type: 'string',
        description: 'The class as the user names it — a partial name matches ("web programming").',
      },
      date: {
        type: 'string',
        description: 'YYYY-MM-DD, or "today" / "yesterday" / "tomorrow". Defaults to today.',
      },
      occurrence_id: { type: 'integer', description: 'An occurrence id from query_schedule.' },
      status: { type: 'string', enum: ['attended', 'missed', 'excused', 'clear'] },
    }, ['status']),
    summarize(i) {
      const r = resolveOccurrence(i);
      const what = r.row
        ? `“${r.row.title}” on ${r.row.date}`
        : i.class_name
          ? `“${i.class_name}” on ${normalizeAttendanceDate(i.date).date ?? i.date ?? 'today'}`
          : `occurrence #${i.occurrence_id}`;
      if (i.status === 'clear') return `Clear the attendance mark on ${what}`;
      const tail = i.status === 'missed' && r.row?.source_type === 'class'
        ? ' (queues an absence email)' : '';
      return `Mark ${what} as ${i.status}${tail}`;
    },
    run(i) {
      const r = resolveOccurrence(i);
      if (r.error) return { error: r.error };
      // 'clear' isn't a stored status — it means "put this back the way it was":
      // pending for a meeting that has happened, upcoming for one that hasn't.
      const status = i.status === 'clear'
        ? (r.row.date <= dateStr() ? 'pending' : 'upcoming')
        : i.status;
      const row = markAttendance(r.row.id, status);
      if (!row) return { error: `No occurrence with id ${r.row.id}.` };
      return {
        ok: true,
        occurrence_id: row.id,
        title: row.title,
        date: row.date,
        status: row.attendance_status,
        cleared: i.status === 'clear' || undefined,
        note: i.status === 'missed' && row.source_type === 'class'
          ? 'An absence email is queued for review.'
          : undefined,
      };
    },
  },

  {
    name: 'attendance_record',
    access: 'read',
    description:
      'The user\'s class attendance record — how many meetings of each class they attended, ' +
      'missed or were excused from, the percentage, and which past meetings are still unrecorded. ' +
      'Use for "how many classes have I missed", "what\'s my attendance in database programming", ' +
      '"did I log Monday". class_name narrows it to one class.',
    input_schema: strict({
      class_name: { type: 'string', description: 'Optional — a partial class name narrows the record.' },
    }, []),
    run({ class_name }) {
      let classes = db.prepare('SELECT id, name, days FROM classes ORDER BY name').all();
      if (class_name) {
        const r = resolveRow('classes', { name: class_name });
        if (r.error) return { error: r.error };
        classes = classes.filter((c) => c.id === r.row.id);
      }
      const today = dateStr();
      const rows = classes.map((c) => {
        const counts = { attended: 0, missed: 0, excused: 0 };
        const unrecorded = [];
        const occs = db.prepare(
          `SELECT date, attendance_status FROM occurrences
            WHERE source_type = 'class' AND source_id = ? ORDER BY date`
        ).all(c.id);
        for (const o of occs) {
          if (o.attendance_status in counts) counts[o.attendance_status] += 1;
          // A meeting that has already happened but carries no verdict is the
          // actionable half of this answer — it is what Spidey should offer to log.
          else if (o.date <= today) unrecorded.push(o.date);
        }
        return {
          class_id: c.id, class: c.name.trim(), ...counts, ...attendanceRate(counts),
          meetings_total: occs.length,
          unrecorded_count: unrecorded.length,
          unrecorded_recent: unrecorded.slice(-5),
        };
      });
      return { count: rows.length, classes: rows };
    },
  },

  // ---- classes -------------------------------------------------------------------

  {
    name: 'list_classes',
    access: 'read',
    description: 'List the user\'s classes: days, times, location, professor, term dates.',
    input_schema: strict({}),
    run() {
      const rows = db.prepare(
        `SELECT id, name, days, start_time, end_time, location, professor_name, term_start, term_end
           FROM classes ORDER BY name`
      ).all();
      return { count: rows.length, classes: rows };
    },
  },

  {
    name: 'create_class',
    access: 'mutate',
    description:
      'Add a class to the schedule. days is a comma list of 3-letter codes ("Mon,Wed,Fri"). ' +
      'Occurrences generate across the term automatically when days + term dates are given.',
    input_schema: strict({
      name: { type: 'string' },
      days: { type: 'string', description: 'Comma list: Mon,Tue,Wed,Thu,Fri,Sat,Sun.' },
      start_time: { type: 'string', description: 'HH:MM (24h).' },
      end_time: { type: 'string', description: 'HH:MM (24h).' },
      term_start: { type: 'string', description: 'YYYY-MM-DD.' },
      term_end: { type: 'string', description: 'YYYY-MM-DD.' },
      location: { type: 'string' },
      professor_name: { type: 'string' },
    }, ['name']),
    summarize: (i) =>
      `Add class “${i.name}”${i.days ? ` on ${i.days}` : ''}${i.start_time ? ` at ${i.start_time}` : ''}`,
    run(i) {
      const id = db.prepare(
        `INSERT INTO classes (name, days, start_time, end_time, term_start, term_end, location, professor_name)
         VALUES (?,?,?,?,?,?,?,?)`
      ).run(i.name, i.days ?? null, i.start_time ?? null, i.end_time ?? null,
            i.term_start ?? null, i.term_end ?? null, i.location ?? null, i.professor_name ?? null).lastInsertRowid;
      generateForClass(id);
      emit({
        source: 'classes', kind: 'class.created', actor: 'agent',
        ref: { type: 'class', id },
        payload: { name: i.name, days: i.days ?? null, start_time: i.start_time ?? null },
      });
      return db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
    },
  },

  {
    name: 'delete_class',
    access: 'mutate',
    description:
      'Remove a class and ALL its schedule occurrences, attendance history included (same as deleting ' +
      'it in the UI). Exact class name or id from list_classes.',
    input_schema: strict({
      class: { type: 'string', description: 'Exact class name (or numeric id as a string).' },
    }, ['class']),
    summarize(i) {
      const r = resolveExact('classes', /^\d+$/.test(i.class) ? { id: Number(i.class) } : { name: i.class });
      return `Delete class ${r.row ? `“${r.row.name}”` : `“${i.class}”`}`;
    },
    run(i) {
      const r = resolveExact('classes', /^\d+$/.test(i.class) ? { id: Number(i.class) } : { name: i.class });
      if (r.error) return { error: r.error };
      deleteClassOccurrences(r.row.id);
      db.prepare('DELETE FROM classes WHERE id = ?').run(r.row.id);
      emit({
        source: 'classes', kind: 'class.deleted', actor: 'agent',
        ref: { type: 'class', id: r.row.id }, payload: { name: r.row.name },
      });
      return { ok: true, deleted: r.row.name };
    },
  },

  // ---- money ----------------------------------------------------------------------

  {
    name: 'list_transactions',
    access: 'read',
    description: 'Recent transactions. Filter by month (YYYY-MM) and/or category.',
    input_schema: strict({
      month: { type: 'string', description: 'YYYY-MM, defaults to the current month.' },
      category: { type: 'string' },
      limit: { type: 'integer', description: 'Max rows, default 25.' },
    }),
    run({ month, category, limit }) {
      const m = month || dateStr().slice(0, 7);
      const rows = db.prepare(
        `SELECT id, date, amount, type, category, note FROM transactions
          WHERE substr(date,1,7) = ? ${category ? 'AND LOWER(category) = LOWER(?)' : ''}
          ORDER BY date DESC, id DESC LIMIT ?`
      ).all(...(category ? [m, category, Math.min(limit || 25, 100)] : [m, Math.min(limit || 25, 100)]));
      const total = rows.filter((r) => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
      return { month: m, count: rows.length, expense_total: Math.round(total * 100) / 100, transactions: rows };
    },
  },

  {
    name: 'delete_transaction',
    access: 'mutate',
    description:
      'Delete a logged transaction by id (get ids from list_transactions). The productivity score ' +
      'entry it created is removed with it.',
    input_schema: strict({
      transaction_id: { type: 'integer', description: 'The transaction id (from list_transactions).' },
    }, ['transaction_id']),
    summarize(i) {
      const t = db.prepare('SELECT amount, category, date FROM transactions WHERE id = ?').get(i.transaction_id);
      return t
        ? `Delete $${t.amount} ${t.category} transaction from ${t.date}`
        : `Delete transaction #${i.transaction_id}`;
    },
    run({ transaction_id }) {
      const t = db.prepare('SELECT * FROM transactions WHERE id = ?').get(transaction_id);
      if (!t) return { error: `No transaction with id ${transaction_id}.` };
      db.prepare('DELETE FROM transactions WHERE id = ?').run(transaction_id);
      removeActivity(`budget:budget.entry_logged:${transaction_id}`);
      emit({
        source: 'budget', kind: 'transaction.deleted', actor: 'agent',
        ref: { type: 'transaction', id: transaction_id },
        payload: { amount: t.amount, category: t.category, date: t.date },
      });
      return { ok: true, deleted: { amount: t.amount, category: t.category, date: t.date } };
    },
  },

  {
    name: 'set_budget_limit',
    access: 'mutate',
    description: 'Set (or update) the monthly budget limit for a category.',
    input_schema: strict({
      category: { type: 'string' },
      limit_amount: { type: 'number', description: 'Dollars for the month.' },
      month: { type: 'string', description: 'YYYY-MM, defaults to the current month.' },
    }, ['category', 'limit_amount']),
    summarize: (i) => `Set ${i.category} budget to $${Number(i.limit_amount).toFixed(2)} for ${i.month || dateStr().slice(0, 7)}`,
    run(i) {
      const month = i.month || dateStr().slice(0, 7);
      db.prepare(
        `INSERT INTO budgets (category, month, limit_amount) VALUES (?,?,?)
         ON CONFLICT(category, month) DO UPDATE SET limit_amount = excluded.limit_amount`
      ).run(i.category, month, i.limit_amount);
      emit({
        source: 'budget', kind: 'budget.limit_set', actor: 'agent',
        payload: { category: i.category, month, limit_amount: i.limit_amount },
      });
      return db.prepare('SELECT * FROM budgets WHERE category = ? AND month = ?').get(i.category, month);
    },
  },

  // ---- productivity -----------------------------------------------------------------

  {
    name: 'productivity_summary',
    access: 'read',
    description:
      'The user\'s productivity pulse: a 0–100 Momentum Index (50 = their own baseline; ' +
      'above = trending up, below = down) with a word label (Resting/Cooling/Steady/Building/Peaking), ' +
      'plus streak, this/last week output totals, and top activity source. ' +
      'Use for "how productive have I been", "am I on track".',
    input_schema: strict({}),
    run() {
      const s = productivitySummary();
      return { ...s, streak_days: streakDays() };
    },
  },

  {
    name: 'list_goals',
    access: 'read',
    description: 'Goals with live progress and pace (ahead/behind for the current period).',
    input_schema: strict({
      status: { type: 'string', enum: ['active', 'met', 'missed', 'all'] },
    }),
    run({ status }) {
      const where = !status || status === 'all' ? '1=1' : `status = '${status}'`;
      const rows = db.prepare(`SELECT * FROM goals WHERE ${where} ORDER BY status = 'active' DESC, id DESC LIMIT 30`).all();
      return { count: rows.length, goals: rows.map((g) => goalView(g)) };
    },
  },

  {
    name: 'goal_checkin',
    access: 'mutate',
    description:
      'Log a manual "I did it today" progress point on a goal (one per day; undo removes it). Same as the ✓ button on Insights.',
    input_schema: strict({
      goal: { type: 'string', description: 'Goal title (or numeric id as a string).' },
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
      undo: { type: 'boolean', description: 'true removes the day\'s check-in instead.' },
    }, ['goal']),
    summarize(i) {
      const r = resolveRow('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      const label = r.row ? `“${r.row.title}”` : `“${i.goal}”`;
      return `${i.undo ? 'Undo today\'s check-in on' : 'Check in on'} goal ${label}${i.date ? ` (${i.date})` : ''}`;
    },
    run(i) {
      const r = resolveRow('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      if (r.error) return { error: r.error };
      const g = r.row;
      const today = dateStr();
      const date = i.date || today;
      const key = `goals:goal.progress:${g.id}:${date}`;
      const existing = db.prepare('SELECT 1 FROM activity_events WHERE dedupe_key = ?').get(key);
      if (i.undo && existing) removeActivity(key);
      else if (!i.undo && !existing) {
        recordActivity({
          source: 'manual', event_type: 'goal.progress', entity_id: g.id,
          goal_id: g.id, project_id: g.project_id || null,
          occurred_at: date === today ? `${date} ${timeStr()}:00` : `${date} 12:00:00`,
          metadata: { value: 1, title: g.title, date }, dedupe_key: key,
        });
      }
      refreshGoalStatuses();
      return goalView(db.prepare('SELECT * FROM goals WHERE id = ?').get(g.id));
    },
  },

  {
    name: 'create_goal',
    access: 'mutate',
    description:
      'Create a productivity goal — a measurable target for a period that HQ tracks automatically from the user\'s ' +
      'logged activity (tasks done, classes attended, habits, expenses, etc.). ' +
      'metric_type: count (number of events, the default), minutes (time spent), currency (dollars), or percent (0–100). ' +
      'cadence (weekly/monthly/yearly) sets the tracking window when period_start/period_end are omitted. ' +
      'By default ALL activity counts toward the goal; narrow it with sources and/or event_types (comma-separated), ' +
      'and/or tie it to one project with project_id. The user can also tick manual daily check-ins (see goal_checkin).',
    input_schema: strict({
      title: { type: 'string', description: 'What the goal is, e.g. "Complete 10 tasks" or "Study 300 minutes".' },
      target_value: { type: 'number', description: 'The number to reach within the period. Default 1.' },
      metric_type: { type: 'string', enum: ['count', 'minutes', 'currency', 'percent'] },
      cadence: { type: 'string', enum: ['weekly', 'monthly', 'yearly'], description: 'Tracking window. Default weekly.' },
      description: { type: 'string', description: 'Optional note about the goal.' },
      category: { type: 'string', description: 'Optional life-area tag, e.g. Health, Career, Learning, Finance.' },
      recurring: { type: 'boolean', description: 'true = auto re-arm into the next period when this one ends (good for weekly habits).' },
      sources: {
        type: 'string',
        description:
          'Optional comma-separated activity sources that count, e.g. "tasks,habits". ' +
          'Known sources: tasks, classes, events, budget, medical, habits, manual. Omit to count all activity.',
      },
      event_types: {
        type: 'string',
        description: 'Optional comma-separated event types to count, e.g. "task.completed". Omit for all.',
      },
      project_id: { type: 'integer', description: 'Count only activity on this project (id from list_projects).' },
      period_start: { type: 'string', description: 'YYYY-MM-DD. Omit to use the current cadence window.' },
      period_end: { type: 'string', description: 'YYYY-MM-DD. Omit to use the current cadence window.' },
    }, ['title']),
    summarize: (i) =>
      `Create ${i.cadence || 'weekly'} goal “${i.title}” — target ${i.target_value ?? 1} ${i.metric_type || 'count'}` +
      `${i.sources ? ` · from ${i.sources}` : ''}`,
    run(i) {
      const { sources, event_types, ...rest } = i;
      const filter = {};
      if (sources) filter.sources = listOf(sources);
      if (event_types) filter.event_types = listOf(event_types);
      const goal = createGoal({ ...rest, ...(Object.keys(filter).length ? { source_filter: filter } : {}) });
      if (goal.error) return { error: goal.error };
      emit({
        source: 'goals', kind: 'goal.created', actor: 'agent',
        ref: { type: 'goal', id: goal.id },
        payload: {
          title: goal.title, target_value: goal.target_value,
          metric_type: goal.metric_type, cadence: goal.cadence,
        },
      });
      return goal;
    },
  },

  {
    name: 'update_goal',
    access: 'mutate',
    description:
      'Modify an existing goal (id/title from list_goals): raise or lower target_value, change cadence or metric_type, ' +
      'retitle it, edit the description, re-scope what counts (sources/event_types), link a project, shift the period, ' +
      'or archive it (status="archived") / reopen it (status="active"). Only the fields you pass change. ' +
      'This is how you refine or add features to a goal after it exists.',
    input_schema: strict({
      goal: { type: 'string', description: 'Goal title or numeric id (as a string), from list_goals.' },
      title: { type: 'string' },
      target_value: { type: 'number' },
      metric_type: { type: 'string', enum: ['count', 'minutes', 'currency', 'percent'] },
      cadence: { type: 'string', enum: ['weekly', 'monthly', 'yearly'] },
      description: { type: 'string' },
      category: { type: 'string', description: 'Life-area tag; empty string clears it.' },
      recurring: { type: 'boolean', description: 'true = auto re-arm each period; false = one-off.' },
      sources: { type: 'string', description: 'Comma-separated sources to count (replaces the filter). Empty string clears it.' },
      event_types: { type: 'string', description: 'Comma-separated event types to count (replaces the filter).' },
      project_id: { type: 'integer' },
      period_start: { type: 'string', description: 'YYYY-MM-DD' },
      period_end: { type: 'string', description: 'YYYY-MM-DD' },
      status: { type: 'string', enum: ['active', 'met', 'missed', 'archived'] },
    }, ['goal']),
    summarize(i) {
      const r = resolveRow('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      const label = r.row ? `“${r.row.title}”` : `“${i.goal}”`;
      const fields = Object.keys(i).filter((k) => k !== 'goal');
      return `Update goal ${label} (${fields.length ? fields.join(', ') : 'no changes'})`;
    },
    run(i) {
      const { goal, sources, event_types, ...patch } = i;
      const r = resolveRow('goals', /^\d+$/.test(goal) ? { id: Number(goal) } : { name: goal }, 'title');
      if (r.error) return { error: r.error };
      // Rebuild the filter only when either list field was supplied. An empty
      // string clears that side; omitting both leaves the stored filter as-is.
      if (sources !== undefined || event_types !== undefined) {
        const filter = {};
        if (sources) filter.sources = listOf(sources);
        if (event_types) filter.event_types = listOf(event_types);
        patch.source_filter = Object.keys(filter).length ? filter : '';
      }
      const updated = updateGoal(r.row.id, patch);
      if (updated.error) return { error: updated.error };
      emit({
        source: 'goals', kind: 'goal.updated', actor: 'agent',
        ref: { type: 'goal', id: r.row.id },
        payload: { title: updated.title, changed: Object.keys(patch) },
      });
      return updated;
    },
  },

  {
    name: 'log_goal_progress',
    access: 'mutate',
    description:
      'Add progress toward a goal by an AMOUNT — use when the user says they did part of a goal: ' +
      '"add 3 to my reading goal", "log 45 minutes of study", "set my thesis to 70%". ' +
      'mode "add" (default) increments count/minutes/currency goals by `amount`; mode "set" writes an ' +
      'absolute value and is ONLY valid for percent goals. For a plain once-a-day "did it today" tick, ' +
      'use goal_checkin instead. Progress also lands automatically from tracked activity — this is the manual path.',
    input_schema: strict({
      goal: { type: 'string', description: 'Goal title (or numeric id as a string), from list_goals.' },
      amount: { type: 'number', description: 'How much to add (add mode), or the value to set (set mode).' },
      mode: { type: 'string', enum: ['add', 'set'], description: 'add = increment (default); set = absolute, percent goals only.' },
      note: { type: 'string', description: 'Optional short note stored with the progress point.' },
      date: { type: 'string', description: 'YYYY-MM-DD, defaults to today.' },
    }, ['goal', 'amount']),
    summarize(i) {
      const r = resolveRow('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      const label = r.row ? `“${r.row.title}”` : `“${i.goal}”`;
      return `${i.mode === 'set' ? `Set ${label} to ${i.amount}` : `Add ${i.amount} to goal ${label}`}`;
    },
    run(i) {
      const r = resolveRow('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      if (r.error) return { error: r.error };
      const res = logProgress(r.row.id, { amount: i.amount, mode: i.mode, date: i.date, note: i.note });
      if (res.error) return { error: res.error };
      emit({
        source: 'goals', kind: 'goal.progress', actor: 'agent',
        ref: { type: 'goal', id: r.row.id },
        payload: { title: res.goal.title, amount: i.amount, mode: i.mode || 'add', current: res.goal.current },
      });
      return res.goal;
    },
  },

  {
    name: 'delete_goal',
    access: 'mutate',
    description:
      'Delete a goal entirely (use update_goal with status "archived" to just retire it). ' +
      'Exact goal title or id from list_goals. Its check-in/met score entries are removed; ' +
      'real auto-logged activity stays.',
    input_schema: strict({
      goal: { type: 'string', description: 'Exact goal title (or numeric id as a string).' },
    }, ['goal']),
    summarize(i) {
      const r = resolveExact('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      return `Delete goal ${r.row ? `“${r.row.title}”` : `“${i.goal}”`}`;
    },
    run(i) {
      const r = resolveExact('goals', /^\d+$/.test(i.goal) ? { id: Number(i.goal) } : { name: i.goal }, 'title');
      if (r.error) return { error: r.error };
      // Sweep the goal's meta-events BEFORE the row goes (FK is SET NULL —
      // afterwards they'd be unfindable). Mirrors the DELETE /goals route.
      const meta = db.prepare(
        `SELECT dedupe_key FROM activity_events
          WHERE goal_id = ? AND event_type IN ('goal.progress', 'goal.met') AND dedupe_key IS NOT NULL`
      ).all(r.row.id);
      for (const m of meta) removeActivity(m.dedupe_key);
      db.prepare('DELETE FROM goals WHERE id = ?').run(r.row.id);
      emit({
        source: 'goals', kind: 'goal.deleted', actor: 'agent',
        ref: { type: 'goal', id: r.row.id }, payload: { title: r.row.title },
      });
      return { ok: true, deleted: r.row.title };
    },
  },

  {
    name: 'list_projects',
    access: 'read',
    description: 'Projects with status, last activity, and stale flag (no activity 14+ days).',
    input_schema: strict({}),
    run() {
      const now = Date.now();
      const rows = db.prepare(
        `SELECT p.id, p.name, p.status, p.started_at, p.completed_at,
                (SELECT MAX(occurred_at) FROM activity_events e WHERE e.project_id = p.id) AS last_activity
           FROM projects p ORDER BY p.status = 'active' DESC, p.created_at DESC LIMIT 30`
      ).all().map((p) => {
        const ref = p.last_activity || p.started_at;
        const days = ref ? Math.floor((now - new Date(ref.replace(' ', 'T'))) / 86400000) : null;
        return { ...p, days_since_activity: days, stale: p.status === 'active' && days !== null && days >= 14 };
      });
      return { count: rows.length, projects: rows };
    },
  },

  // ---- notifications -----------------------------------------------------------------

  {
    name: 'create_project',
    access: 'mutate',
    description: 'Start tracking a project (shows on Insights; shipping it later scores heavily).',
    input_schema: strict({
      name: { type: 'string' },
      description: { type: 'string' },
    }, ['name']),
    summarize: (i) => `Create project “${i.name}”`,
    run(i) {
      const dup = db.prepare('SELECT id, name FROM projects WHERE LOWER(name) = LOWER(?)').get(i.name);
      if (dup) return { error: `Project “${dup.name}” already exists (#${dup.id}).` };
      const id = db.prepare(
        `INSERT INTO projects (name, description, status, started_at, tags) VALUES (?,?, 'active', ?, '[]')`
      ).run(i.name, i.description ?? null, dt(new Date())).lastInsertRowid;
      recordActivity({
        source: 'projects', event_type: 'project.created', entity_id: id, project_id: id,
        metadata: { name: i.name },
      });
      return db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    },
  },

  {
    name: 'update_project',
    access: 'mutate',
    description:
      'Change a project\'s status: active, shipped (complete — scores heavily), or abandoned. ' +
      'Exact project name or id from list_projects.',
    input_schema: strict({
      project: { type: 'string', description: 'Exact project name (or numeric id as a string).' },
      status: { type: 'string', enum: ['active', 'shipped', 'abandoned'] },
    }, ['project', 'status']),
    summarize(i) {
      const r = resolveRow('projects', /^\d+$/.test(i.project) ? { id: Number(i.project) } : { name: i.project });
      const label = r.row ? `“${r.row.name}”` : `“${i.project}”`;
      return i.status === 'shipped' ? `Mark project ${label} SHIPPED` : `Set project ${label} to ${i.status}`;
    },
    run(i) {
      const r = resolveRow('projects', /^\d+$/.test(i.project) ? { id: Number(i.project) } : { name: i.project });
      if (r.error) return { error: r.error };
      const cur = r.row;
      const shippedNow = i.status === 'shipped' && cur.status !== 'shipped';
      db.prepare(
        `UPDATE projects SET status = ?, updated_at = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?`
      ).run(i.status, dt(new Date()), shippedNow ? dt(new Date()) : null, cur.id);
      if (shippedNow) {
        recordActivity({
          source: 'projects', event_type: 'project.shipped', entity_id: cur.id, project_id: cur.id,
          metadata: { name: cur.name },
        });
      } else if (cur.status === 'shipped' && i.status !== 'shipped') {
        removeActivity(`projects:project.shipped:${cur.id}`); // un-shipped — score reflects truth
      }
      return db.prepare('SELECT * FROM projects WHERE id = ?').get(cur.id);
    },
  },

  {
    name: 'delete_project',
    access: 'mutate',
    description: 'Delete a project and its score entries. Exact project name or id from list_projects.',
    input_schema: strict({
      project: { type: 'string', description: 'Exact project name (or numeric id as a string).' },
    }, ['project']),
    summarize(i) {
      const r = resolveExact('projects', /^\d+$/.test(i.project) ? { id: Number(i.project) } : { name: i.project });
      return `Delete project ${r.row ? `“${r.row.name}”` : `“${i.project}”`}`;
    },
    run(i) {
      const r = resolveExact('projects', /^\d+$/.test(i.project) ? { id: Number(i.project) } : { name: i.project });
      if (r.error) return { error: r.error };
      db.prepare('DELETE FROM projects WHERE id = ?').run(r.row.id);
      removeActivity(`projects:project.created:${r.row.id}`);
      removeActivity(`projects:project.shipped:${r.row.id}`);
      emit({
        source: 'projects', kind: 'project.deleted', actor: 'agent',
        ref: { type: 'project', id: r.row.id }, payload: { name: r.row.name },
      });
      return { ok: true, deleted: r.row.name };
    },
  },

  // ---- internships (the Summer-2027 board) ------------------------------------

  {
    name: 'list_internships',
    access: 'read',
    description: 'The internship application board: company, role, tiers, applied status, apply URL.',
    input_schema: strict({}),
    run() {
      const { internships, total, appliedCount } = listInternships();
      return {
        count: total,
        applied: appliedCount,
        internships: internships.map((r) => ({
          id: r.id, company: r.company, role: r.role, tier: r.tier, fit: r.fit,
          applied: r.applied, url: r.url,
        })),
      };
    },
  },

  {
    name: 'set_internship_applied',
    access: 'mutate',
    description:
      'Check an internship application off (or un-check it). Match by exact company name from ' +
      'list_internships; add role when one company has several postings.',
    input_schema: strict({
      company: { type: 'string', description: 'Exact company name (case-insensitive).' },
      role: { type: 'string', description: 'Disambiguates when the company has multiple postings.' },
      applied: { type: 'boolean' },
    }, ['company', 'applied']),
    summarize: (i) => `Mark ${i.company}${i.role ? ` (${i.role})` : ''} ${i.applied ? 'APPLIED' : 'not applied'}`,
    run(i) {
      const all = listInternships().internships.filter((r) => r.company.toLowerCase() === i.company.toLowerCase());
      const rows = i.role ? all.filter((r) => r.role.toLowerCase().includes(i.role.toLowerCase())) : all;
      if (!rows.length) return { error: `No internship matches “${i.company}”${i.role ? ` / “${i.role}”` : ''}.` };
      if (rows.length > 1) {
        return { error: `Ambiguous — ${i.company} has: ${rows.map((r) => r.role).join('; ')}. Pass role.` };
      }
      const out = setInternshipApplied(rows[0].id, i.applied);
      return { ok: true, company: rows[0].company, role: rows[0].role, applied: i.applied, board: out ?? undefined };
    },
  },

  {
    name: 'add_internship',
    access: 'mutate',
    description: 'Add a target to the internship board. url is the application page (required — the checkbox links to it).',
    input_schema: strict({
      company: { type: 'string' },
      role: { type: 'string' },
      url: { type: 'string', description: 'The application page URL.' },
      tier: { type: 'string', enum: ['S', 'A', 'B'], description: 'Program quality tier. Default B.' },
      location: { type: 'string' },
    }, ['company', 'role', 'url']),
    summarize: (i) => `Add internship target ${i.company} — ${i.role}`,
    run(i) {
      listInternships(); // ensures the board is seeded before we append (return unused)
      const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) m FROM internships').get().m;
      const id = db.prepare(
        `INSERT INTO internships (company, role, url, tier, fit, location, sort_order)
         VALUES (?,?,?,?,?,?,?)`
      ).run(i.company, i.role, i.url, i.tier ?? 'B', 'C', i.location ?? null, max + 1).lastInsertRowid;
      emit({
        source: 'internships', kind: 'internship.added', actor: 'agent',
        ref: { type: 'internship', id }, payload: { company: i.company, role: i.role },
      });
      return db.prepare('SELECT * FROM internships WHERE id = ?').get(id);
    },
  },

  {
    name: 'delete_internship',
    access: 'mutate',
    description: 'Remove a target from the internship board. Exact company (plus role when ambiguous).',
    input_schema: strict({
      company: { type: 'string', description: 'Exact company name (case-insensitive).' },
      role: { type: 'string', description: 'Disambiguates when the company has multiple postings.' },
    }, ['company']),
    summarize: (i) => `Remove internship target ${i.company}${i.role ? ` (${i.role})` : ''}`,
    run(i) {
      const all = listInternships().internships.filter((r) => r.company.toLowerCase() === i.company.toLowerCase());
      const rows = i.role ? all.filter((r) => r.role.toLowerCase().includes(i.role.toLowerCase())) : all;
      if (!rows.length) return { error: `No internship matches “${i.company}”${i.role ? ` / “${i.role}”` : ''}.` };
      if (rows.length > 1) {
        return { error: `Ambiguous — ${i.company} has: ${rows.map((r) => r.role).join('; ')}. Pass role.` };
      }
      db.prepare('DELETE FROM internships WHERE id = ?').run(rows[0].id);
      emit({
        source: 'internships', kind: 'internship.removed', actor: 'agent',
        ref: { type: 'internship', id: rows[0].id }, payload: { company: rows[0].company, role: rows[0].role },
      });
      return { ok: true, deleted: `${rows[0].company} — ${rows[0].role}` };
    },
  },

  {
    name: 'list_notifications',
    access: 'read',
    description: 'The user\'s notifications (unread first). Kinds: reminder, attendance, budget, email, info.',
    input_schema: strict({
      unread_only: { type: 'boolean', description: 'Default true.' },
    }),
    run({ unread_only }) {
      const where = unread_only === false ? '1=1' : 'read = 0';
      const rows = db.prepare(
        `SELECT id, kind, title, body, created_at, read FROM notifications
          WHERE ${where} ORDER BY read ASC, id DESC LIMIT 25`
      ).all();
      return { count: rows.length, notifications: rows };
    },
  },

  // ---- map -----------------------------------------------------------------------------
  //
  // v0.127.0 replaced the three list/add/delete_map_place tools. They pinned
  // arbitrary places on the retired Leaflet /map tab, whose table is gone; the
  // geography that survived is people-shaped — contacts pinned where they live,
  // on the Spidey Map. Adding and removing a contact is add_person /
  // delete_person, so only the positioning needs a tool of its own.

  {
    name: 'pin_contact',
    access: 'mutate',
    description:
      'Place a contact on the Spidey Map. Position with lat/lng, or with `near` — the exact name of an ' +
      'already-pinned contact to drop them beside. Pass clear: true to remove their pin (the contact stays). ' +
      'There is no geocoder: HQ stays offline, so a place NAME alone cannot be turned into coordinates.',
    input_schema: strict({
      person: { type: 'string', description: 'Exact contact name (or numeric id as a string).' },
      lat: { type: 'number' },
      lng: { type: 'number' },
      near: { type: 'string', description: 'Exact name of an already-pinned contact to drop this one next to.' },
      clear: { type: 'boolean', description: 'Remove the pin instead of setting one.' },
    }, ['person']),
    summarize: (i) =>
      i.clear ? `Remove ${i.person}'s map pin` : `Pin ${i.person} on the map${i.near ? ` near “${i.near}”` : ''}`,
    run(i) {
      const r = resolveExact('people', /^\d+$/.test(i.person) ? { id: Number(i.person) } : { name: i.person });
      if (r.error) return { error: r.error };
      const p = r.row;

      if (i.clear) {
        db.prepare('UPDATE people SET lat = NULL, lng = NULL WHERE id = ?').run(p.id);
        emit({ source: 'people', kind: 'person.unpinned', actor: 'agent', ref: { type: 'person', id: p.id }, payload: { name: p.name } });
        return { ok: true, unpinned: p.name };
      }

      let lat = i.lat, lng = i.lng;
      if (lat == null || lng == null) {
        if (!i.near) return { error: 'Give lat/lng, or `near` (the exact name of an already-pinned contact).' };
        const anchor = db.prepare(
          'SELECT name, lat, lng FROM people WHERE LOWER(name) = LOWER(?) AND lat IS NOT NULL'
        ).get(i.near);
        if (!anchor) return { error: `No pinned contact named exactly “${i.near}”.` };
        lat = anchor.lat + 0.0012; // ~130m offset so the pins don't stack
        lng = anchor.lng + 0.0012;
      }
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: `${lat}, ${lng} is not on Earth.` };

      db.prepare('UPDATE people SET lat = ?, lng = ? WHERE id = ?').run(lat, lng, p.id);
      emit({
        source: 'people', kind: 'person.pinned', actor: 'agent',
        ref: { type: 'person', id: p.id }, payload: { name: p.name, lat, lng },
      });
      return { ok: true, person: p.name, lat, lng };
    },
  },

  // ---- résumé -----------------------------------------------------------------
  // Reuses lib/resume.js so the agent and the Resume tab are one code path.
  // Addressed by LABEL (or defaults to the master), sections by NAME, so the
  // model never has to guess ids.
  //
  // A résumé is a Reactive-Resume-v5 document whose twelve sections each have
  // their OWN field names (a job has company/position/period, a degree has
  // school/degree/grade, a certification has title/issuer/date). These tools
  // deliberately do NOT expose that: they speak one generic entry vocabulary
  // (title / organization / location / dates / bullets) that lib/resume/entry.js
  // maps onto whichever section is being written. Asking the model to pick the
  // right one of twelve vocabularies before it can add a job is how you get an
  // award with a `company` field.
  {
    name: 'list_resumes',
    access: 'read',
    description:
      'List the user\'s résumé versions (master + job-tailored variants) with labels and when each was last edited.',
    input_schema: strict({}),
    run() {
      const rows = listResumes();
      return { count: rows.length, resumes: rows };
    },
  },
  {
    name: 'get_resume',
    access: 'read',
    description:
      'Read a résumé — contact details, summary, and every section with its entries (including bullets and entry ids). ' +
      'Omit label to get the master. Use this before suggesting edits, and to get the entry_id for updates and deletions.',
    input_schema: strict({
      label: { type: 'string', description: 'Which version, by label. Omit for the master résumé.' },
    }),
    run(i) {
      const { row, error } = resolveResume({ label: i.label });
      if (error) return { error };
      return resumeForAgent(row.id);
    },
  },
  {
    name: 'add_resume_entry',
    access: 'mutate',
    description:
      'Add an entry (a job, degree, project, certification, award, skill group…) to a section of a résumé. ' +
      'Section is addressed by name, e.g. "Experience" or "experience". Bullets are the achievement lines. ' +
      'If the section is not currently placed on a page it will be placed, so the entry actually shows up.',
    input_schema: strict({
      section: { type: 'string', description: 'Section name, e.g. Experience / Education / Projects / Skills / Certifications.' },
      title: { type: 'string', description: 'Role, degree, project name, certification, or skill-group name.' },
      label: { type: 'string', description: 'Which résumé version. Omit for the master.' },
      organization: { type: 'string', description: 'Employer, school, issuer, or awarder.' },
      location: { type: 'string' },
      start_date: { type: 'string', description: 'Freeform, e.g. "Jun 2025".' },
      end_date: { type: 'string', description: 'Freeform. Omit if current.' },
      current: { type: 'boolean', description: 'True if this is ongoing ("Present").' },
      bullets: { type: 'array', items: { type: 'string' }, description: 'Achievement lines. On Skills/Interests these become keywords.' },
    }, ['section', 'title']),
    summarize: (i) =>
      `Add “${i.title}”${i.organization ? ` at ${i.organization}` : ''} to the ${i.section} section` +
      `${i.label ? ` of the “${i.label}” résumé` : ''}${i.bullets?.length ? ` (${i.bullets.length} bullet${i.bullets.length === 1 ? '' : 's'})` : ''}`,
    run(i) {
      const r = resolveResume({ label: i.label });
      if (r.error) return { error: r.error };
      const { section, label, ...fields } = i;
      const added = addItem(r.row.id, section, fields, { actor: 'agent' });
      if (added.error) return { error: added.error };
      return { ok: true, entry_id: added.id, resume: added.resume, section: added.section };
    },
  },
  {
    name: 'update_resume_entry',
    access: 'mutate',
    description:
      'Rewrite an existing résumé entry — retitle it, fix dates, or replace its bullets (e.g. tighten the wording). ' +
      'Call get_resume first to get the entry id. Only the fields you pass change; bullets REPLACE the existing list.',
    input_schema: strict({
      entry_id: { type: 'string', description: 'From get_resume.' },
      label: { type: 'string', description: 'Which résumé version the entry is on. Omit for the master.' },
      title: { type: 'string' },
      organization: { type: 'string' },
      location: { type: 'string' },
      start_date: { type: 'string' },
      end_date: { type: 'string' },
      current: { type: 'boolean' },
      bullets: { type: 'array', items: { type: 'string' }, description: 'Replaces ALL bullets on this entry.' },
    }, ['entry_id']),
    summarize: (i) => {
      const what = Object.keys(i).filter((k) => k !== 'entry_id' && k !== 'label');
      return `Update résumé entry ${i.title ? `“${i.title}”` : `#${i.entry_id}`} (${what.join(', ')})` +
        (i.bullets ? ` — replacing bullets with ${i.bullets.length}` : '');
    },
    run(i) {
      const { entry_id, label, ...patch } = i;
      const r = resolveResume({ label });
      if (r.error) return { error: r.error };
      const out = updateItem(r.row.id, entry_id, patch, { actor: 'agent' });
      if (out.error) return { error: out.error };
      return { ok: true, entry_id, section: out.section };
    },
  },
  {
    name: 'delete_resume_entry',
    access: 'mutate',
    description:
      'Remove one entry (a job, project, award, etc.) from a résumé. Call get_resume first for the entry id.',
    input_schema: strict({
      entry_id: { type: 'string', description: 'From get_resume.' },
      label: { type: 'string', description: 'Which résumé version. Omit for the master.' },
    }, ['entry_id']),
    summarize(i) {
      const r = resolveResume({ label: i.label });
      if (r.error) return `Delete résumé entry #${i.entry_id}`;
      const found = findItem(getFullResume(r.row.id).data, i.entry_id);
      return found
        ? `Delete “${itemLabel(found.type, found.item)}” from the ${found.section.title} section`
        : `Delete résumé entry #${i.entry_id}`;
    },
    run(i) {
      const r = resolveResume({ label: i.label });
      if (r.error) return { error: r.error };
      const out = deleteItem(r.row.id, i.entry_id, { actor: 'agent' });
      if (out.error) return { error: out.error };
      return { ok: true, deleted: out.title };
    },
  },

  {
    name: 'set_resume_contact',
    access: 'mutate',
    description:
      'Set the header details of a résumé: full name, headline, email, phone, location. Omit label for the master.',
    input_schema: strict({
      label: { type: 'string', description: 'Which version. Omit for the master.' },
      full_name: { type: 'string' },
      headline: { type: 'string', description: 'One-line tagline under the name.' },
      email: { type: 'string' },
      phone: { type: 'string' },
      location: { type: 'string' },
    }),
    summarize: (i) => {
      const fields = Object.keys(i).filter((k) => k !== 'label');
      return `Set résumé header (${fields.join(', ')})${i.label ? ` on “${i.label}”` : ''}`;
    },
    run(i) {
      const { label, ...patch } = i;
      const r = resolveResume({ label });
      if (r.error) return { error: r.error };
      const out = setContact(r.row.id, patch, { actor: 'agent' });
      if (out?.error) return { error: out.error };
      return { ok: true, resume: r.row.label };
    },
  },
  {
    name: 'set_resume_template',
    access: 'mutate',
    description:
      `Change how a résumé LOOKS — its template, and optionally the accent colour and text size. ` +
      `Templates: ${TEMPLATE_IDS.join(', ')}. This changes styling only; no content is touched.`,
    input_schema: strict({
      template: { type: 'string', enum: [...TEMPLATE_IDS], description: 'Which design to use.' },
      label: { type: 'string', description: 'Which version. Omit for the master.' },
      accent: { type: 'string', description: 'Accent colour as a hex code, e.g. "#2563a8".' },
      font_size: { type: 'number', description: 'Body text size in points, 6–24. Smaller fits more on a page.' },
    }, ['template']),
    summarize: (i) =>
      `Restyle the résumé as “${i.template}”${i.accent ? ` with accent ${i.accent}` : ''}${i.font_size ? ` at ${i.font_size}pt` : ''}`,
    run(i) {
      const r = resolveResume({ label: i.label });
      if (r.error) return { error: r.error };
      const ops = [{ op: 'set', path: 'metadata.template', value: i.template }];
      if (i.accent) ops.push({ op: 'set', path: 'metadata.design.colors.primary', value: rgba(i.accent) });
      if (i.font_size) ops.push({ op: 'set', path: 'metadata.typography.body.fontSize', value: Number(i.font_size) });
      const out = applyResumeOps(r.row.id, ops, { actor: 'agent' });
      if (out?.error) return { error: out.error };
      return { ok: true, resume: r.row.label, template: i.template };
    },
  },

  // ---- app control & self-awareness -----------------------------------------
  {
    name: 'open_window',
    access: 'read',
    description:
      'Open (navigate to) a section of the HQ app on the user\'s screen. Use whenever the user asks to see, show, ' +
      'open, pull up, or go to a part of HQ — "open the calendar", "show me my budget", "pull up my tasks". ' +
      `Windows: ${WINDOW_LIST}. Executes instantly, no confirmation needed.`,
    input_schema: strict({
      window: { type: 'string', description: 'Which window/section to open, e.g. "calendar", "budget", "tasks".' },
    }, ['window']),
    summarize: (i) => `Open the ${i.window} window`,
    run(i) {
      const w = resolveWindow(i.window);
      if (!w) return { error: `No HQ window called “${i.window}”. Windows: ${WINDOW_LIST}.` };
      // Every open page listens for this on /api/os/ws (components/os/OsNavigator.jsx).
      broadcast({ type: 'ui.navigate', path: w.path, window: w.label });
      emit({ source: 'agent', kind: 'agent.window_opened', actor: 'agent', payload: { window: w.label, path: w.path } });
      return { ok: true, opened: w.label, path: w.path };
    },
  },
  {
    name: 'self_status',
    access: 'read',
    description:
      'Your own live status — self-awareness. Returns the HQ version, the model you are running on, your persona ' +
      'dials, which capabilities are enabled (web research, system access, self-update), voice/wake-word settings, ' +
      'active protocols, and your most recent actions from the event log. Call it when the user asks what you are ' +
      'doing, what you just did, what you have been up to, what you can do, or anything about your own state or ' +
      'configuration. Answer from this data — never guess about yourself.',
    input_schema: strict({}),
    async run() {
      const cfg = getOsConfig();
      // Dynamic import: protocols.js sits above the tool layer; a static import
      // here would risk a cycle through the voice orchestrator's module graph.
      const { contentActive, allEarsActive, studyStatus, buildActive } = await import('../protocols.js');
      const recent = db.prepare(
        `SELECT ts, source, kind, actor, payload_json FROM os_events
          WHERE kind NOT IN ('agent.turn_started', 'agent.responded', 'voice.transcript', 'agent.tool_called')
          ORDER BY id DESC LIMIT 12`
      ).all().map((e) => {
        let detail = null;
        try {
          const p = e.payload_json ? JSON.parse(e.payload_json) : null;
          detail = p?.summary || p?.window || p?.tool || p?.text || null;
          if (typeof detail === 'string' && detail.length > 90) detail = detail.slice(0, 89) + '…';
        } catch { /* raw event is still useful */ }
        return { ts: e.ts, kind: e.kind, actor: e.actor, ...(detail ? { detail } : {}) };
      });
      const study = studyStatus();
      return {
        version: getHqVersion(),
        uptime_minutes: Math.round(process.uptime() / 60),
        model: buildActive() ? (cfg.agent.build_model || cfg.agent.model) : cfg.agent.model,
        effort: cfg.agent.effort,
        persona: { wit: cfg.agent.wit, depth: cfg.agent.depth },
        capabilities: {
          web_research: cfg.agent.web.enabled,
          system_access: cfg.agent.system.enabled,
          system_write: cfg.agent.system.allow_write,
          system_exec: cfg.agent.system.allow_exec,
          self_update: cfg.agent.forge?.enabled === true,
          auto_trusted_mutations: cfg.agent.auto?.all === true,
        },
        voice: {
          enabled: cfg.voice.enabled,
          wake_word: cfg.voice.wake_word,
          conversation_mode: cfg.voice.conversation_mode === true,
          stand_down_phrases: 'a closing phrase ("thank you", "that\'s all") stops listening; the wake word re-activates',
        },
        protocols: {
          content: contentActive(),
          all_ears: allEarsActive(),
          study: study.active ? study : false,
        },
        recent_actions: recent,
      };
    },
  },

  // ---- host/system access (opt-in, taint-walled, confirmed) -----------------
  // Defined in system-tools.js — access: 'system'. See that file for the
  // four-way gating. Off unless [agent.system] enabled = true.
  // ---- self-update (the Forge) ---------------------------------------------
  {
    name: 'update_self',
    access: 'system', systemKind: 'exec',
    description:
      'Modify HQ\'s own source code — you rewriting yourself. Use whenever the user asks to change how you or HQ ' +
      'works: new features, protocol behavior, UI changes, fixes. Never claim you cannot change your own code — this ' +
      'tool is exactly that. Write `instruction` as a precise engineering brief (what to build/change, expected ' +
      'behavior, constraints). The update runs in the background: the code is edited, tests and a build must pass, ' +
      'everything is committed to git with a rollback checkpoint, then HQ restarts itself. Propose it, let the ' +
      'confirmation flow run, then tell the user it is underway and that you will announce the result.',
    input_schema: strict({
      instruction: {
        type: 'string',
        description: 'Precise description of the code change: what to build or modify, expected behavior, any constraints.',
      },
    }, ['instruction']),
    summarize(i) {
      const t = String(i.instruction || '');
      return `Rewrite my own code: ${t.length > 140 ? t.slice(0, 139) + '…' : t}`;
    },
    async run(i) {
      const { startForge } = await import('./forge.js');
      return startForge({ instruction: i.instruction });
    },
  },

  ...SYSTEM_TOOLS,
];

export const toolByName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

// What the Messages API sees: name/description/schema with strict validation.
export function apiToolDefs() {
  return TOOLS.map(({ name, description, input_schema }) => ({
    name,
    description,
    input_schema,
    strict: true,
  }));
}

// Human-readable one-liner for confirmation cards.
export function summarizeAction(name, input) {
  const t = toolByName[name];
  if (!t) return `${name}(${JSON.stringify(input)})`;
  try {
    return t.summarize ? t.summarize(input) : `${name} ${JSON.stringify(input)}`;
  } catch {
    return `${name} ${JSON.stringify(input)}`;
  }
}
