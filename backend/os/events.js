// The HQ/OS event bus — one function, one append-only table.
// emit() must never break business logic: failures log to stderr and return
// null instead of throwing. History is protected by DB triggers (no UPDATE or
// DELETE on os_events survives).
//
// ref: { type, id } points at the entity the event is about. For events that
// arrive via the activity funnel, ref.type is the activity `source`; note the
// classes/events/medical sources use *occurrence* ids as their entity ids.
import { db } from './db.js';
import { broadcast } from './ws.js';

let stmt = null;

export function emit({
  source,
  kind,
  actor = 'user',
  sessionId = null,
  ref = null,
  payload = null,
}) {
  if (!source || !kind) return null;
  try {
    stmt ??= db.prepare(
      `INSERT INTO os_events (source, kind, actor, session_id, ref_type, ref_id, payload_json)
       VALUES (?,?,?,?,?,?,?)`
    );
    const info = stmt.run(
      source,
      kind,
      actor,
      sessionId,
      ref?.type ?? null,
      ref?.id != null ? String(ref.id) : null,
      payload ? JSON.stringify(payload) : null
    );
    // Mirror every bus event to connected pages so open views (e.g. the
    // Calendar) can reload live when Jarvis or another tab mutates data.
    // broadcast() no-ops when no WS server is attached (tests, scripts).
    broadcast({ type: 'os.event', id: info.lastInsertRowid, source, kind, actor });
    return info.lastInsertRowid;
  } catch (e) {
    console.warn('[os/events] emit failed:', e.message);
    return null;
  }
}

// Read helper for the /os/events debugger page and tests.
export function listEvents({ source, kind, actor, sessionId, since, ids, limit = 100, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (ids) {
    // ?ids=1,2,3 — used by brain evidence links to jump to source events.
    const list = String(ids).split(',').map((n) => Number(n)).filter(Number.isFinite);
    if (!list.length) return [];
    where.push(`id IN (${list.map(() => '?').join(',')})`);
    args.push(...list);
  }
  if (source) { where.push('source = ?'); args.push(source); }
  if (kind) { where.push('kind LIKE ?'); args.push(kind + '%'); }
  if (actor) { where.push('actor = ?'); args.push(actor); }
  if (sessionId) { where.push('session_id = ?'); args.push(sessionId); }
  if (since) { where.push('ts >= ?'); args.push(since); }
  const sql = `SELECT * FROM os_events
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY id DESC LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0);
}

// Distinct sources present, for the debugger's filter dropdown.
export function eventSources() {
  return db.prepare('SELECT DISTINCT source FROM os_events ORDER BY source').all().map((r) => r.source);
}
