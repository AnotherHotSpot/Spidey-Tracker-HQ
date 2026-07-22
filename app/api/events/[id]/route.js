import { db } from '@/backend/db';
import { syncEventOccurrence, deleteEventOccurrences } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body, noContent } from '@/lib/http';
import { normalize } from '../_normalize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const e = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
  if (!e) return err('not found', 404);
  return json(e);
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
  if (!existing) return err('not found', 404);
  const e = normalize(await body(req));
  const cols = Object.keys(e);
  if (cols.length) {
    db.prepare(`UPDATE events SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((k) => e[k]), id
    );
  }
  syncEventOccurrence(id);
  const rescheduled = e.datetime_start && e.datetime_start !== existing.datetime_start;
  emit({
    source: 'events',
    kind: rescheduled ? 'event.rescheduled' : 'event.updated',
    ref: { type: 'event', id: existing.id },
    payload: rescheduled
      ? { title: existing.title, from: existing.datetime_start, to: e.datetime_start }
      : { title: existing.title, fields: cols },
  });
  return json(db.prepare('SELECT * FROM events WHERE id = ?').get(id));
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
  deleteEventOccurrences(id);
  db.prepare('DELETE FROM events WHERE id = ?').run(id);
  if (existing) {
    emit({
      source: 'events', kind: 'event.deleted',
      ref: { type: 'event', id: existing.id },
      payload: { title: existing.title, datetime_start: existing.datetime_start },
    });
  }
  return noContent();
}
