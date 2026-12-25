// The lock as the SERVER enforces it, against a real booted HQ (lock.test.js has
// the state machine). Until v1.6.2 with the lock on: HQ could not be opened in its
// own app, the token stream was handed out, the microphone stayed open and an
// open window never locked by itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(path.join(tmpdir(), 'hq-lockgate-'));
process.env.HQ_DB = path.join(dir, 'test.db');
process.env.HQ_OS_CONFIG = path.join(dir, 'os.toml');
writeFileSync(process.env.HQ_OS_CONFIG, '[lock]\nenabled = true\nidle_minutes = 0.05\n'); // 3 seconds

const PASS = 'let me in please';
let db, app;
before(async () => {
  ({ db } = await import('../os/db.js'));
  const lock = await import('../os/lock.js');
  assert.equal(lock.enroll({ passphrase: PASS }).ok, true);
  // Waits for a 200 from /api/health, as electron/main.js and shell/webview.mjs do.
  app = await (await import('./api-app.js')).listenApp();
});
after(async () => {
  await app?.close();
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
});

const status = async (p, headers) => (await fetch(app.origin + p, { headers })).status;
const unlock = async (passphrase) => (await (await fetch(app.origin + '/api/os/lock', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'unlock-passphrase', passphrase }),
})).json()).ok;
const upgrade = (p) => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(app.origin);
  const req = http.request({
    hostname, port, path: p,
    headers: { Connection: 'Upgrade', Upgrade: 'websocket', Origin: app.origin, 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'MDEyMzQ1Njc4OWFiY2RlZg==' },
  });
  req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
  req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
  req.on('error', reject);
  req.end();
});

test('locked: its own app can open it, and nothing else gets anything', async () => {
  assert.equal(await status('/api/health'), 200);
  assert.equal(await status('/api/tasks'), 423);
  assert.equal(await upgrade('/api/os/ws'), 423);
  assert.equal(await unlock('nope'), false);
  assert.equal(await status('/api/tasks'), 423, 'a wrong passphrase changes nothing');
});

test("locked: Next's data address is no way round it", async () => {
  // With a proxy.js, /_next/data/<build>/api/x.json reaches the route of /api/x.
  const build = readFileSync(path.join(root, '.next', 'BUILD_ID'), 'utf8').trim();
  assert.equal(await status(`/_next/data/${build}/api/tasks.json`), 404);
  const script = (await (await fetch(app.origin + '/')).text()).match(/\/_next\/static\/[^"]+\.js/)[0];
  assert.equal(await status(script), 200, 'its scripts still come');
});

test('unlocked: the rest opens, sockets too', async () => {
  assert.equal(await unlock(PASS), true);
  const tasks = await fetch(app.origin + '/api/tasks');
  assert.equal(tasks.status, 200);
  assert.equal(tasks.headers.get('cache-control'), 'no-store', 'the browser keeps no copy');
  assert.equal(await upgrade('/api/os/ws'), 101);
});

test('an address that is none costs the socket, not the server', async () => {
  await assert.rejects(upgrade('//'), /hang up|ECONNRESET/);
  assert.equal(await status('/api/health'), 200);
});

test('a person keeps it open, a page asking on a clock does not', async () => {
  await unlock(PASS);
  const ask = async (headers) => {
    await new Promise((r) => setTimeout(r, 1000));
    return status('/api/tasks', headers);
  };
  for (let i = 0; i < 5; i++) assert.equal(await ask({ 'X-HQ-Input': '1' }), 200, 'somebody is there');
  let last = 200;
  for (let i = 0; i < 6 && last !== 423; i++) last = await ask();
  assert.equal(last, 423, 'only clocks asked, so it locked');
});

test('the lock takes the microphone and gives it back, and leaves an open form alone', () => {
  // In the pages, which this suite cannot run: without it the mic silently stays off.
  const read = (p) => readFileSync(path.join(root, p), 'utf8');
  assert.match(read('backend/os/voice/index.js'), /onLock\.add\(\(\) => \{ standby\('locked'\); client\?\.close\(4003, 'locked'\); \}\)/);
  assert.match(read('components/Modal.jsx'), /onInteractOutside=\{[^\n]*'\.lockscreen'\)\) e\.preventDefault\(\)/);
  assert.match(read('components/os/LockScreen.jsx'), /dispatchEvent\(new CustomEvent\('hq:unlocked'\)\)/);
  for (const p of ['components/os/VoiceOrb.jsx', 'components/jarvis/useJarvisVoice.js']) {
    assert.match(read(p), /ev\.code === 4003\) \{\s*lockedOut\.current = true/, p);
    assert.match(read(p), /if \(lockedOut\.current && !rig\.current[^)]*\) arm\(/, p);
    assert.match(read(p), /addEventListener\('hq:unlocked', onUnlocked\)/, p);
  }
});
