import { db } from '@/backend/db';
import { generateForClass } from '@/backend/lib/occurrences';
import { emit } from '@/backend/os/events';
import { json, err, body } from '@/lib/http';
import { normalize } from './_normalize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return json(db.prepare('SELECT * FROM classes ORDER BY active DESC, name').all());
}

export async function POST(req) {
  const c = normalize(await body(req));
  if (!c.name) return err('name is required');
  const cols = Object.keys(c);
  const id = db
    .prepare(`INSERT INTO classes (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .run(...cols.map((k) => c[k])).lastInsertRowid;
  generateForClass(id);
  emit({
    source: 'classes', kind: 'class.created',
    ref: { type: 'class', id },
    payload: { name: c.name, days: c.days ?? null, start_time: c.start_time ?? null },
  });
  return json(db.prepare('SELECT * FROM classes WHERE id = ?').get(id), { status: 201 });
}
