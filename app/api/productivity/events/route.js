import { db } from '@/backend/db';
import { json, q } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// --- raw event feed (the audit trail) ---------------------------------------
export async function GET(req) {
  const { source, from, to, limit: rawLimit, offset: rawOffset } = q(req);
  const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);
  const conds = [];
  const args = [];
  if (source) { conds.push('source = ?'); args.push(source); }
  if (from) { conds.push('occurred_at >= ?'); args.push(`${from} 00:00:00`); }
  if (to) { conds.push('occurred_at < ?'); args.push(`${to} 23:59:59`); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM activity_events ${where}`).get(...args).n;
  const rows = db
    .prepare(
      `SELECT id, occurred_at, source, event_type, entity_id, project_id, goal_id,
              weight, duration_minutes, metadata_json
         FROM activity_events ${where}
        ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(...args, limit, offset);
  return json({ total, limit, offset, events: rows });
}
