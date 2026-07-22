import { db } from '@/backend/db';
import { syncEventOccurrence } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body } from '@/lib/http';
import { normalize } from './_normalize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(db.prepare('SELECT * FROM events ORDER BY datetime_start').all());
}

export async function POST(req) {
  const e = normalize(await body(req));
  if (!e.title || !e.datetime_start) return err('title and datetime_start are required');
  const cols = Object.keys(e);
  const id = db
    .prepare(`INSERT INTO events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => e[k])).lastInsertRowid;
  syncEventOccurrence(id);
  emit({
    source: 'events', kind: 'event.created',
    ref: { type: 'event', id },
    payload: { title: e.title, datetime_start: e.datetime_start, category: e.category ?? 'personal' },
  });
  return json(db.prepare('SELECT * FROM events WHERE id = ?').get(id), { status: 201 });
}
