// The API suite — the only coverage the 131 endpoints have.
//
// It began life as the parity net for the Next.js migration, replaying this
// script against Express and Next and diffing them. That gate did its job (143
// endpoints, byte-identical) and retired with Express; what remains is the
// half that keeps paying rent: replaying the whole surface against the real
// server and asserting statuses, headers and the Content Protocol behaviours.
//
// backend/routes/ never had a single test before this existed. It is now the
// regression net for app/api/**.
//
// It boots the ACTUAL server (backend/test/api-app.js) rather than a
// reconstruction, so it tests what ships. That needs a build — run
// `npm run build` first.
//
// Convention (see scoring.test.js / os.test.js): HQ_DB must point at a scratch
// file BEFORE anything imports db.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-parity-'));
process.env.HQ_DB = path.join(dir, 'parity.db');
// Keep the vault bridge and voice out of this: we are testing the HTTP surface.
process.env.HQ_USER_NAME = 'Parity';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let replay, STEPS, listenApp, server;

before(async () => {
  // Seed through the real seeder so the surface has data to read. It is a
  // script (it process.exit()s when data exists), so run it as a child.
  const seed = spawnSync(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', 'backend/seed.js', '--reset'],
    { cwd: root, env: { ...process.env }, encoding: 'utf8' }
  );
  assert.equal(seed.status, 0, `seed failed: ${seed.stderr || seed.stdout}`);

  ({ replay, STEPS } = await import('./api-surface.js'));
  ({ listenApp } = await import('./api-app.js'));
  server = await listenApp();
});

after(async () => {
  try { await server?.close(); } catch { /* already down */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// ---- 1. coverage --------------------------------------------------------

// These two always cover the FULL surface — PARITY_ONLY narrows the cross-stack
// gate below, but it must never quietly shrink our coverage of Express itself.
test('every endpoint in the surface responds without an undocumented server error', async () => {
  const results = await replay(server.origin, { steps: STEPS });
  const failures = results
    .filter((r, i) => r.status >= 500 && STEPS[i].expect !== r.status)
    .map((r) => `${r.method} ${r.path} → ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  assert.deepEqual(failures, [], 'endpoints returned an unexpected 5xx');
});

test('status codes match the documented expectations', async () => {
  const results = await replay(server.origin, { steps: STEPS });
  const wrong = [];
  for (const [i, step] of STEPS.entries()) {
    const got = results[i].status;
    const want = step.expect;
    if (want !== undefined) {
      if (got !== want) wrong.push(`${step.name}: expected ${want}, got ${got}`);
    } else if (got >= 400) {
      wrong.push(`${step.name}: expected success, got ${got}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// ---- 2. the behaviours the UI alone would not catch -----------------------

test('the .ics export keeps its calendar content-type and filename', async () => {
  const res = await fetch(server.origin + '/api/data/export.ics');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/calendar/);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="hq-calendar-\d{4}-\d{2}-\d{2}\.ics"/);
  const text = await res.text();
  assert.match(text, /^BEGIN:VCALENDAR/);
  assert.match(text, /END:VCALENDAR\r\n$/);
});

test('the JSON export is a downloadable attachment carrying every table', async () => {
  const res = await fetch(server.origin + '/api/data/export');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="hq-export-\d{4}-\d{2}-\d{2}\.json"/);
  const body = await res.json();
  assert.equal(body.app, 'HQ');
  assert.ok(body.tables && typeof body.tables === 'object');
});

// seed.js does not seed the people table, so the mask tests make their own.
async function givenPeople() {
  for (const p of [
    { name: 'Sarah Chen', relationship: 'friend', email: 'sarah@example.com' },
    { name: 'Marcus Webb', relationship: 'colleague', email: 'marcus@example.com' },
  ]) {
    await fetch(server.origin + '/api/people', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p),
    });
  }
}

const setProtocol = async (active) => {
  const res = await fetch(server.origin + '/api/os/protocols', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocol: 'content', active }),
  });
  // Fail loudly rather than let a silently-unset protocol make the mask
  // assertions below pass for the wrong reason.
  const text = await res.text();
  assert.equal(res.status, 200, `could not set content protocol: ${text}`);
  return JSON.parse(text);
};

test('Content Protocol masks life data but leaves the /api/os control plane real', async () => {
  await givenPeople();
  const real = await (await fetch(server.origin + '/api/people')).json();
  assert.ok(real.length > 0, 'need people to mask');

  const osReal = await (await fetch(server.origin + '/api/os/health')).json();

  await setProtocol(true);
  try {
    const masked = await (await fetch(server.origin + '/api/people')).json();
    assert.equal(masked.length, real.length, 'masking must preserve structure');
    assert.notDeepEqual(
      masked.map((p) => p.name),
      real.map((p) => p.name),
      'names should be masked while Content Protocol is active'
    );
    assert.deepEqual(masked.map((p) => p.id), real.map((p) => p.id), 'ids must pass through unmasked');

    // The UI needs the control plane real even while masked (server.js:68).
    const osMasked = await (await fetch(server.origin + '/api/os/health')).json();
    assert.deepEqual(osMasked, osReal, '/api/os must be exempt from the mask');
  } finally {
    await setProtocol(false);
  }

  const restored = await (await fetch(server.origin + '/api/people')).json();
  assert.deepEqual(
    restored.map((p) => p.name),
    real.map((p) => p.name),
    'deactivating the protocol must restore real data on the next request'
  );
});

test('the mask is deterministic — the same real value maps to the same alias', async () => {
  await givenPeople();
  await setProtocol(true);
  try {
    const a = await (await fetch(server.origin + '/api/people')).json();
    const b = await (await fetch(server.origin + '/api/people')).json();
    assert.deepEqual(a.map((p) => p.name), b.map((p) => p.name));
    assert.ok(a.length > 0);
  } finally {
    await setProtocol(false);
  }
});

// ---- 3. the migration gate — RETIRED --------------------------------------
//
// api-gate.test.js compared this same script against Express and Next, response
// for response, and was the gate on deleting Express. It passed on 143
// endpoints with one body exempt (/api/os/brief/today, whose body is prose
// written by Claude), Express was removed, and the gate went with it — it
// booted Express, so it cannot run and should not linger as dead code.
//
// What it taught, kept here because the next person will hit it: the replay
// MUTATES. Its diff is only meaningful when each stack is freshly seeded, run
// once, and has no scheduler/voice/vault mutating underneath it. Getting that
// wrong produced 69 phantom diffs that were purely the gate's own footprints.
