// What THIS Node's built-in SQLite can actually do.
//
// `node:sqlite` is compiled into the Node binary, so its feature set is a
// property of the runtime, not of anything we install. FTS5 in particular is
// NOT universal: it was switched on in Node 22.16 (nodejs/node#57621) and is
// absent from 22.5–22.15 and the whole 23.x line — which are perfectly capable
// of running the rest of HQ. A Mac on Node 23 got through migrations 001 and
// 002 and then died on `CREATE VIRTUAL TABLE ... USING fts5`, taking
// `npm run build` down with it ("Failed to collect page data for ...").
//
// So HQ asks instead of assuming. The probe runs against `temp.` — the
// per-connection temporary schema — so a capability check never writes a table
// into the user's database, and never has to clean one out of it either.
//
// HQ_NO_FTS5=1 forces the no-FTS5 answer on a runtime that has it. That is how
// the fallback path is tested on a machine that can't reproduce the bug
// (backend/test/vault-keyword.test.js).

/** Can this connection create an FTS5 table? Cached per connection. */
export function fts5Available(conn) {
  if (process.env.HQ_NO_FTS5 === '1') return false;
  if (cache.has(conn)) return cache.get(conn);
  let ok = false;
  try {
    conn.exec('CREATE VIRTUAL TABLE temp.hq_fts5_probe USING fts5(x)');
    conn.exec('DROP TABLE temp.hq_fts5_probe');
    ok = true;
  } catch {
    ok = false; // "no such module: fts5" on a Node built without it
  }
  cache.set(conn, ok);
  return ok;
}

// WeakMap, not a plain object: the entry disappears with the connection rather
// than pinning a closed database handle alive for the life of the process.
const cache = new WeakMap();
