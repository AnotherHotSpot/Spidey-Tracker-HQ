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

// The calendar's all-day row keys off `start_time IS NULL`, which only happens
// when datetime_start is DATE-ONLY. The form used to force ' 00:00', so every
// timeless appointment became a midnight block clamped to the top of the day.
test('a date-only appointment produces an all-day occurrence', async () => {
  const res = await fetch(server.origin + '/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'All-day probe', datetime_start: '2027-04-02' }),
  });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.datetime_start, '2027-04-02');

  const cal = await (await fetch(`${server.origin}/api/calendar?start=2027-04-02&end=2027-04-02`)).json();
  const occ = cal.occurrences.find((o) => o.title === 'All-day probe');
  assert.ok(occ, 'the appointment must appear on the calendar');
  assert.equal(occ.start_time, null, 'no start time means all-day, not midnight');

  await fetch(`${server.origin}/api/events/${created.id}`, { method: 'DELETE' });
});

// Editing rebuilt datetime_end from the START date, so opening and saving an
// overnight appointment dragged its end back before its start.
test('an overnight appointment keeps its next-day end through a round trip', async () => {
  const res = await fetch(server.origin + '/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Night probe',
      datetime_start: '2027-04-03 23:00',
      datetime_end: '2027-04-04 02:00',
    }),
  });
  const created = await res.json();

  // What the form now sends back when you save without changing anything.
  await fetch(`${server.origin}/api/events/${created.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Night probe',
      datetime_start: '2027-04-03 23:00',
      datetime_end: '2027-04-04 02:00',
    }),
  });
  const after = await (await fetch(`${server.origin}/api/events/${created.id}`)).json();
  assert.equal(after.datetime_end, '2027-04-04 02:00', 'the end must not fall back to the start date');
  assert.ok(after.datetime_end > after.datetime_start, 'end must stay after start');

  await fetch(`${server.origin}/api/events/${created.id}`, { method: 'DELETE' });
});

// The People sidebar reads these off the list endpoint — search across more
// than the name, the "last touched" line, and the four sort orders. Losing a
// column here degrades the UI silently (search stops matching, sorts go flat).
test('the people list carries the sidebar columns', async () => {
  await givenPeople();
  const list = await (await fetch(server.origin + '/api/people')).json();
  assert.ok(list.length > 0, 'need people');
  for (const col of ['traits', 'how_met', 'location', 'email', 'created_at', 'connection_count', 'note_count', 'last_interaction']) {
    assert.ok(col in list[0], `people list is missing ${col}`);
  }
  // v0.127.0 — the Spidey Map contacts panel reads these straight off the list
  // and renders no pin at all if they are absent.
  for (const col of ['lat', 'lng', 'notes', 'group_ids']) {
    assert.ok(col in list[0], `people list is missing ${col}`);
  }
});

// The pin is the whole contacts feature. normalizePerson coerces and range-
// checks the coordinates, and a silent drop there looks exactly like "the map
// is broken" from the panel — nothing errors, the dot just never appears.
test('a contact pin round-trips through PATCH, and off-globe values are rejected', async () => {
  await givenPeople();
  const people = await (await fetch(server.origin + '/api/people')).json();
  const id = people[0].id;
  const patch = (body) => fetch(`${server.origin}/api/people/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());

  // Strings are what an <input> hands you; they must land as REAL numbers.
  const pinned = await patch({ lat: '40.0', lng: '-75.0' });
  assert.equal(pinned.lat, 40.0);
  assert.equal(pinned.lng, -75.0);

  const bogus = await patch({ lat: 999, lng: -75.0 });
  assert.equal(bogus.lat, null, 'a latitude off the globe must not be stored');

  const cleared = await patch({ lat: null, lng: null });
  assert.equal(cleared.lat, null);
  assert.equal(cleared.lng, null);
});

// Guards a real trap: the Content Protocol routes any key containing "contact"
// to the NAME masker, so calling this column `last_contact` rewrote a date into
// a fake person's name. Whatever it is called, it must stay date-shaped.
test('the last-interaction column survives the Content Protocol as a date', async () => {
  await givenPeople();
  const people = await (await fetch(server.origin + '/api/people')).json();
  const id = people[0].id;
  const res = await fetch(`${server.origin}/api/people/${id}/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-08-01', kind: 'call', body: 'mask probe' }),
  });
  assert.equal(res.status, 201);

  await setProtocol(true);
  try {
    const masked = await (await fetch(server.origin + '/api/people')).json();
    const row = masked.find((p) => p.id === id);
    assert.match(row.last_interaction, /^\d{4}-\d{2}-\d{2}$/, 'last_interaction must not be name-masked');
  } finally {
    await setProtocol(false);
  }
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
