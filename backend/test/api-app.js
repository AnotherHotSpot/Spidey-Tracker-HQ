// Boots the real HQ server (server.js -> Next) on an ephemeral port, against a
// scratch DB, for the API suite to drive.
//
// This replaces the old Express-mounting harness. Express is gone, so the only
// way to exercise the API is to run the actual server — which is better anyway:
// the suite now tests what ships, not a reconstruction of it.
//
// Two things make this practical:
//   • NODE_ENV=production — boots from the existing .next build instead of
//     starting a dev compiler, so it comes up in a couple of seconds AND does
//     not take Next's dev-server directory lock (only one dev server may run
//     per project dir, so a dev-mode boot here would fight any server you have
//     open in another terminal).
//   • HQ_DISABLE_JOBS=1 — no scheduler, backup, voice or vault. Those mutate
//     life data on their own schedule and would race the assertions.
//
// Requires a build: run `npm run build` first. The suite says so if it is
// missing rather than hanging.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Free-ish port in the ephemeral range; the server fails loudly on a clash. */
const pickPort = () => 9000 + Math.floor(Math.random() * 900);

/**
 * Boot HQ on a scratch DB. Returns { origin, close }.
 * `process.env.HQ_DB` must already point at the scratch file.
 */
export async function listenApp() {
  if (!existsSync(path.join(root, '.next', 'BUILD_ID'))) {
    throw new Error('No .next build found — run `npm run build` before the API suite.');
  }
  const port = pickPort();
  const child = spawn(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', 'server.js'],
    {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: 'production',
        HQ_DISABLE_JOBS: '1',
      },
      stdio: 'ignore',
    }
  );

  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode})`);
    try {
      const r = await fetch(`${origin}/api/health`);
      if (r.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`server did not come up on ${origin} within 60s`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    origin,
    close: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', resolve);
        // child.kill() does NOT reliably reap this on Windows: node spawns its
        // own workers, and killing the parent leaves them listening. Measured —
        // two orphaned servers survived a run and then locked the database out
        // from under `next build`. taskkill /T takes the whole tree.
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          resolve();
          return;
        }
        child.kill();
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 3000);
      }),
  };
}
