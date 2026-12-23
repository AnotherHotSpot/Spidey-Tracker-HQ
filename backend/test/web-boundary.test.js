// What another web page can get out of a running HQ: nothing. Boots the real
// server. Until v1.6.1 a link or a picture on any page the user visited could
// run a program on this PC through the camera picture proxy (CWE-78).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(path.join(tmpdir(), 'hq-boundary-'));
process.env.HQ_DB = path.join(dir, 'boundary.db');

let app;
before(async () => { app = await (await import('./api-app.js')).listenApp(); });
after(async () => {
  await app?.close();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});
const get = (p, headers = {}) => fetch(app.origin + p, { headers });
const proxy = (u) => `/api/osiris/cctv/proxy?url=${encodeURIComponent(u)}`;

test('another web page gets nothing from /api', async () => {
  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await get('/api/tasks', { 'sec-fetch-site': site })).status, 403);
    assert.equal((await get(proxy('https://cdn.skylinewebcams.com/x.jpg'), { 'sec-fetch-site': site })).status, 403);
  }
  assert.equal((await get('/api/tasks', { 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal((await get('/', { 'sec-fetch-site': 'cross-site' })).status, 200, 'a link to HQ itself still opens');
});

test('an /api answer opened as a page cannot act as HQ', async () => {
  assert.equal((await get('/api/tasks')).headers.get('content-security-policy'), 'sandbox');
  assert.doesNotMatch((await get('/')).headers.get('content-security-policy') || '', /sandbox/);
});

test('the camera picture proxy takes one site and nothing that is not an address', async () => {
  for (const u of ['https://example.com/x.jpg', 'http://cdn.skylinewebcams.com/x.jpg', 'https://cdn.skylinewebcams.com.example.com/', 'https://a@example.com/', 'x" & ver & "', '']) {
    assert.ok([400, 403].includes((await get(proxy(u))).status), u);
  }
});

test("Next's picture helper, which fetches inside the server, is off", async () => {
  assert.equal((await get('/_next/image?url=%2Fapi%2Ftasks&w=640&q=75')).status, 404);
});

test('no conversation with Claude leaves its own tools open', () => {
  // Only `tools` is an allow-list; a deny-list left 14 of them open.
  const src = readFileSync(path.join(root, 'backend/os/llm/client.js'), 'utf8');
  assert.equal(src.match(/^ +tools: \[.*\],/gm).length, src.match(/\b_?query\(\{/g).length);
});

test('no route hands text to a shell', () => {
  const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
  const bad = files(path.join(root, 'app')).filter((f) => /child_process/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, [], 'a route that needs a program calls a backend/lib function that uses execFile');
});
