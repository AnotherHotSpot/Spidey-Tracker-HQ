// The network guard: does one request get through, and does the browser attack
// class get refused? These are pure decisions over (host, origin) — no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardRequest, hostnameOf } from '../net-guard.js';

// A fixed allowlist standing in for "this machine": loopback + one LAN IP.
const allow = new Set(['localhost', '127.0.0.1', '::1', '192.168.1.50']);
const ok = (args) => guardRequest(args, allow).ok;

test('hostnameOf strips ports and IPv6 brackets, parses Origins', () => {
  assert.equal(hostnameOf('localhost:8787'), 'localhost');
  assert.equal(hostnameOf('192.168.1.50:8787'), '192.168.1.50');
  assert.equal(hostnameOf('[::1]:8787'), '::1');
  assert.equal(hostnameOf('::1'), '::1');
  assert.equal(hostnameOf('https://evil.com'), 'evil.com');
  assert.equal(hostnameOf('http://localhost:8787'), 'localhost');
  assert.equal(hostnameOf(''), '');
  assert.equal(hostnameOf(undefined), '');
});

test('same-origin app requests pass (with and without Origin)', () => {
  // Browser POST from the app itself.
  assert.ok(ok({ host: 'localhost:8787', origin: 'http://localhost:8787', method: 'POST' }));
  // Top-level GET navigation — no Origin header, that's normal.
  assert.ok(ok({ host: 'localhost:8787', origin: undefined, method: 'GET' }));
  // The phone on the LAN.
  assert.ok(ok({ host: '192.168.1.50:8787', origin: 'http://192.168.1.50:8787', method: 'POST' }));
});

test('non-browser clients (curl, tests, health probe) pass', () => {
  // No Origin, loopback Host — the shape curl and node:test produce.
  assert.ok(ok({ host: 'localhost:8787', origin: undefined, method: 'GET' }));
  assert.ok(ok({ host: '127.0.0.1:8787', origin: undefined, method: 'DELETE' }));
});

test('CSRF: a cross-site POST is refused on the Origin arm', () => {
  const v = guardRequest(
    { host: 'localhost:8787', origin: 'https://evil.com', method: 'POST' },
    allow
  );
  assert.equal(v.ok, false);
  assert.equal(v.code, 403);
});

test('DNS rebinding: a foreign Host is refused even with no Origin', () => {
  // evil.com rebound to 127.0.0.1; browser still sends Host: evil.com.
  const v = guardRequest({ host: 'evil.com', origin: undefined, method: 'GET' }, allow);
  assert.equal(v.ok, false);
  assert.equal(v.code, 403);
});

test('cross-origin WebSocket upgrade is refused', () => {
  assert.equal(
    ok({ host: 'localhost:8787', origin: 'https://evil.com', method: 'UPGRADE' }),
    false
  );
  // Same-origin upgrade (Next HMR / our own clients) still passes.
  assert.ok(ok({ host: 'localhost:8787', origin: 'http://localhost:8787', method: 'UPGRADE' }));
});

test('an unparseable Origin never matches', () => {
  assert.equal(ok({ host: 'localhost:8787', origin: 'http://[malformed', method: 'POST' }), false);
});

test('a missing Host is refused (no header to trust)', () => {
  assert.equal(ok({ host: undefined, origin: undefined, method: 'GET' }), false);
});
