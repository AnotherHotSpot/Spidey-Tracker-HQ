import { db } from '@/backend/db';
import { generateForClass, deleteClassOccurrences } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body, noContent } from '@/lib/http';
import { normalize, validateClass } from '../_normalize';

// Fields whose change alters the generated meetings — and therefore what the
// Calendar is drawing. Used to label the emitted event.
const SCHEDULE_FIELDS = ['days', 'start_time', 'end_time', 'term_start', 'term_end', 'location'];

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req, { params }) {
  const { id } = await params;
  const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  if (!c) return err('not found', 404);
  return json(c);
}

export async function PATCH(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  if (!existing) return err('not found', 404);
  const c = normalize(await body(req));
  // A PATCH body is partial, so validate the MERGED result: patching only
  // term_end has to be checked against the term_start already on the row.
  const invalid = validateClass({ ...existing, ...c });
  if (invalid) return err(invalid);

  const cols = Object.keys(c);
  if (cols.length) {
    db.prepare(`UPDATE classes SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((k) => c[k]), id
    );
  }
  const meetings = generateForClass(id);

  // PATCH emitted NOTHING before this. Editing a class regenerates every
  // meeting of the term — a visible calendar change — but the Calendar page
  // (which live-refreshes off `classes` events) never heard about it, and the
  // os_events audit trail had no record that a class was ever edited.
  const rescheduled = SCHEDULE_FIELDS.some((f) => f in c && c[f] !== existing[f]);
  emit({
    source: 'classes',
    kind: rescheduled ? 'class.rescheduled' : 'class.updated',
    ref: { type: 'class', id: existing.id },
    payload: { name: existing.name, fields: cols, meetings },
  });
  return json({ ...db.prepare('SELECT * FROM classes WHERE id = ?').get(id), meetings });
}

export async function DELETE(req, { params }) {
  const { id } = await params;
  const existing = db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
  deleteClassOccurrences(id);
  db.prepare('DELETE FROM classes WHERE id = ?').run(id);
  if (existing) {
    emit({
      source: 'classes', kind: 'class.deleted',
      ref: { type: 'class', id: existing.id },
      payload: { name: existing.name },
    });
  }
  return noContent();
}
