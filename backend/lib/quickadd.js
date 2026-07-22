// Transparent, rule-based natural-language parser for the quick-add bar.
// Recognises four shapes and never loses input (unmatched text -> a task):
//   expense:      "spent 14 on lunch"
//   class:        "cs class MWF 10-11"
//   task:         "read chapter 3 due friday"  /  "task ..."
//   appointment:  "dentist thursday 2pm"       (default)
import { dateStr, addDays } from './dates.js';

const DOW = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};
const LETTER = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' };

function nextWeekday(dowNum) {
  const now = new Date();
  const diff = (dowNum - now.getDay() + 7) % 7 || 7; // next such day (not today)
  return addDays(dateStr(), diff);
}

function parseTime(str) {
  if (!str) return null;
  const m = str.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// Find a date reference (weekday / today / tomorrow / MM/DD) in the text.
function findDate(text) {
  const lower = text.toLowerCase();
  if (/\btoday\b/.test(lower)) return { date: dateStr(), label: 'today' };
  if (/\btomorrow\b/.test(lower)) return { date: addDays(dateStr(), 1), label: 'tomorrow' };
  for (const [name, num] of Object.entries(DOW)) {
    if (new RegExp(`\\b${name}\\b`).test(lower)) return { date: nextWeekday(num), label: name };
  }
  const md = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (md) {
    let [, m, d, y] = md;
    y = y ? (y.length === 2 ? '20' + y : y) : String(new Date().getFullYear());
    return { date: `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, label: md[0] };
  }
  return null;
}

function findTime(text) {
  const m = text.match(/\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i) || text.match(/\b(\d{1,2}:\d{2})\b/);
  return m ? parseTime(m[1].replace(/\s+/g, '')) : null;
}

export function parseQuickAdd(input) {
  const text = input.trim();

  // 1) Expense
  let m = text.match(/^spent\s+\$?(\d+(?:\.\d+)?)\s*(?:on|for)?\s*(.*)$/i);
  if (m) {
    const amount = parseFloat(m[1]);
    const note = m[2].trim() || 'expense';
    return { kind: 'expense', amount, category: guessCategory(note), note, date: dateStr() };
  }

  // 2) Class — needs compact day codes AND a time range
  const range = text.match(/(\d{1,2}(?::\d{2})?)\s*(am|pm)?\s*[-–]\s*(\d{1,2}(?::\d{2})?)\s*(am|pm)?/i);
  const dayCode = text.match(/\b([MTWRFSU]{2,7})\b/);
  if (range && dayCode && /class|lecture|lab/i.test(text) === true) {
    return buildClass(text, range, dayCode);
  }
  if (range && dayCode && expandDays(dayCode[1])) {
    return buildClass(text, range, dayCode);
  }

  // 3) Task — explicit "task" prefix, a "due" clause, or a repeat clause
  const rep =
    text.match(/\bevery\s+(day|week|month)\b/i) || text.match(/\b(daily|weekly|monthly)\b/i);
  const repeat = rep
    ? { day: 'daily', week: 'weekly', month: 'monthly' }[rep[1].toLowerCase()] || rep[1].toLowerCase()
    : null;
  if (/^task\b/i.test(text) || /\bdue\b/i.test(text) || repeat) {
    const d = findDate(text);
    const title = text
      .replace(/^task\s*/i, '')
      .replace(/\bevery\s+(day|week|month)\b/i, '')
      .replace(/\b(daily|weekly|monthly)\b/i, '')
      .replace(/\bdue\b.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim() || text;
    // A repeating task needs an anchor date for the next occurrence.
    const due = d?.date || (repeat ? dateStr() : null);
    return { kind: 'task', title, due_date: due, repeat: repeat || 'none' };
  }

  // 4) Appointment (default)
  const d = findDate(text);
  const time = findTime(text);
  let title = text;
  if (d) title = title.replace(new RegExp(`\\b${d.label}\\b`, 'i'), '');
  title = title.replace(/\b\d{1,2}(?::\d{2})?\s*(am|pm)?\b/i, '').replace(/\s+/g, ' ').trim();
  return {
    kind: 'event',
    title: title || text,
    date: d?.date || dateStr(),
    time: time || '09:00',
  };
}

function expandDays(code) {
  const days = [...code].map((c) => LETTER[c]).filter(Boolean);
  return days.length === code.length ? days.join(',') : null;
}

function buildClass(text, range, dayCode) {
  const days = expandDays(dayCode[1]) || 'Mon,Wed,Fri';
  const start = parseTime(range[1] + (range[2] || range[4] || ''));
  const end = parseTime(range[3] + (range[4] || ''));
  const name = text
    .replace(range[0], '')
    .replace(dayCode[0], '')
    .replace(/\bclass|lecture|lab\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    kind: 'class',
    name: name || 'New class',
    days,
    start_time: start,
    end_time: end,
    term_start: dateStr(),
    term_end: addDays(dateStr(), 120),
  };
}

function guessCategory(note) {
  const n = note.toLowerCase();
  if (/lunch|dinner|coffee|food|restaurant|takeout|snack/.test(n)) return 'Dining';
  if (/grocer|market|store/.test(n)) return 'Groceries';
  if (/gas|uber|lyft|bus|train|parking/.test(n)) return 'Transport';
  if (/movie|game|concert|ticket/.test(n)) return 'Entertainment';
  if (/rent/.test(n)) return 'Rent';
  return 'Uncategorized';
}
