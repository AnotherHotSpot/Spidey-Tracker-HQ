import { db } from '@/backend/db';
import { insertTx, validateTx } from '@/backend/lib/budget';
import { recordActivity } from '@/backend/lib/activity';
import { json, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Bulk import (from CSV, already mapped on the client).
export async function POST(req) {
  const input = await body(req);
  const rows = Array.isArray(input?.rows) ? input.rows : [];
  let n = 0;
  // A whole import must not fail because one row is junk, but the rows that
  // were dropped have to be REPORTED — silently importing 47 of 50 and saying
  // "imported 47" reads as success.
  const skipped = [];
  // node:sqlite has no .transaction() — BEGIN/COMMIT/ROLLBACK by hand.
  db.exec('BEGIN');
  try {
    for (const [i, t] of rows.entries()) {
      const invalid = validateTx(t);
      if (invalid) { skipped.push({ row: i + 1, reason: invalid }); continue; }
      insertTx(t);
      n++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return json({ error: e.message }, { status: 500 });
  }
  // A CSV import counts once, not per row — no fake score spikes.
  if (n > 0) {
    recordActivity({
      source: 'budget',
      event_type: 'budget.csv_imported',
      metadata: { rows: n },
      dedupe_key: null, // repeatable
    });
  }
  return json({ imported: n, skipped: skipped.length, skippedRows: skipped.slice(0, 20) });
}
