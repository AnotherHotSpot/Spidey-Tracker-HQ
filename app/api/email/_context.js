// Shared by the email queue/log route handlers.
import { db } from '@/backend/db';

/** Attach each row's originating occurrence, so the UI can show what it was for. */
export function withContext(rows) {
  return rows.map((r) => {
    const occ = r.occurrence_id
      ? db.prepare('SELECT source_type, source_id, date FROM occurrences WHERE id = ?').get(r.occurrence_id)
      : null;
    return { ...r, occurrence: occ };
  });
}
