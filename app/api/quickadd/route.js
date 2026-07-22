import { db } from '@/backend/db';
import { parseQuickAdd } from '@/backend/lib/quickadd';
import { generateForClass, syncEventOccurrence } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/quickadd { text }  -> parse and create the right record.
// Returns { kind, summary, parsed } so the UI can show what it understood.
export async function POST(req) {
  const text = ((await body(req))?.text || '').trim();
  if (!text) return err('text required');
  const p = parseQuickAdd(text);

  let summary;
  if (p.kind === 'expense') {
    db.prepare('INSERT INTO transactions (date, amount, type, category, note) VALUES (?,?,?,?,?)')
      .run(p.date, p.amount, 'expense', p.category, p.note);
    summary = `Expense $${p.amount.toFixed(2)} · ${p.category}`;
  } else if (p.kind === 'class') {
    const id = db
      .prepare(
        `INSERT INTO classes (name, days, start_time, end_time, term_start, term_end)
         VALUES (?,?,?,?,?,?)`
      )
      .run(p.name, p.days, p.start_time, p.end_time, p.term_start, p.term_end).lastInsertRowid;
    generateForClass(id);
    summary = `Class "${p.name}" · ${p.days} ${p.start_time || ''}`;
  } else if (p.kind === 'task') {
    db.prepare('INSERT INTO tasks (title, due_date, repeat) VALUES (?,?,?)')
      .run(p.title, p.due_date, p.repeat || 'none');
    summary =
      `Task "${p.title}"` +
      (p.due_date ? ' · due ' + p.due_date : '') +
      (p.repeat && p.repeat !== 'none' ? ' · repeats ' + p.repeat : '');
  } else {
    const id = db
      .prepare('INSERT INTO events (title, datetime_start, datetime_end) VALUES (?,?,?)')
      .run(p.title, `${p.date} ${p.time}`, null).lastInsertRowid;
    syncEventOccurrence(id);
    summary = `Appointment "${p.title}" · ${p.date} ${p.time}`;
  }

  emit({
    source: 'quickadd', kind: 'quickadd.parsed',
    payload: { kind: p.kind, summary, text },
  });
  return json({ kind: p.kind, summary, parsed: p });
}
