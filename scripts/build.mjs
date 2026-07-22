// `next build` with a throwaway database.
//
// WHY (this is not ceremony):
//
// Next's "Collecting page data" step EVALUATES every route module to read its
// config exports. Our route modules import backend/db.js at module scope, so
// the build opens the database and runs migrations as a side effect. Pointed at
// the real data/hq.db that means two bad things:
//
//   1. A build mutates live data. Migrations are idempotent, so it is survivable
//      — but a build should never touch the user's database at all.
//   2. It FAILS when HQ is running: `ERR_SQLITE_ERROR: database is locked`. For
//      a local-first app that is the normal state, and `npm run app` builds
//      before launching Electron — so building while HQ is open would break the
//      one command most likely to be typed.
//
// It also spawns ~7 parallel workers, each opening the same file, which is its
// own lock contention even with nothing else running.
//
// The build does not need real data — it only needs the modules to evaluate. So
// it gets an empty scratch database in tmp and the real one is never touched.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-build-'));
process.env.HQ_DB = path.join(dir, 'build.db');
// Nothing should schedule, back up, listen or index during a build.
process.env.HQ_DISABLE_JOBS = '1';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const r = spawnSync(npx, ['next', 'build', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
  shell: process.platform === 'win32',
});

try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
process.exit(r.status ?? 1);
