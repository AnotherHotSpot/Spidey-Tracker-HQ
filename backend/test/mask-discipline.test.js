// Content Protocol: the structural guard.
//
// lib/http.js gives route handlers two response helpers:
//   json()              masks life data while Content Protocol is active
//   jsonControlPlane()  never masks — for /api/os only
//
// Masking is the default precisely because forgetting it is SILENT: the user
// believes the screen is showing fake data during a screen share while their
// real names, amounts and addresses stream past. Nothing at runtime can tell a
// deliberate exemption from a careless one — but the file tree can.
//
// So this test enforces the one rule that keeps the default safe:
//   • nothing outside app/api/os/** may import jsonControlPlane
//   • nothing inside  app/api/os/** may import json
//
// The parity suite catches a mask regression only on endpoints that happen to
// be in its catalogue. This catches it on every file, including ones nobody
// remembered to add there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const apiDir = path.join(root, 'app', 'api');

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** Named imports pulled from '@/lib/http' in a source file. */
function httpImports(src) {
  const m = src.match(/import\s*\{([^}]+)\}\s*from\s*['"]@\/lib\/http['"]/);
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
}

const files = existsSync(apiDir) ? walk(apiDir) : [];
const rel = (f) => path.relative(root, f).replaceAll('\\', '/');
const isControlPlane = (f) => rel(f).startsWith('app/api/os/');

test('the route tree exists and is being checked', () => {
  assert.ok(files.length > 0, 'no route files found — this guard would pass vacuously');
});

test('only the /api/os control plane may skip the Content Protocol mask', () => {
  const offenders = files
    .filter((f) => !isControlPlane(f))
    .filter((f) => httpImports(readFileSync(f, 'utf8')).includes('jsonControlPlane'))
    .map(rel);
  assert.deepEqual(
    offenders,
    [],
    'these life-data routes import jsonControlPlane and would leak REAL data ' +
      'while the user believes Content Protocol is masking their screen'
  );
});

test('the /api/os control plane must not be masked', () => {
  // Masking the control plane would strand the user in a masked app: it is how
  // the protocol gets turned back OFF, and it carries the agent/config state
  // the UI needs to stay truthful. (content-mask.js:173-175.)
  const offenders = files
    .filter(isControlPlane)
    .filter((f) => httpImports(readFileSync(f, 'utf8')).includes('json'))
    .map(rel);
  assert.deepEqual(offenders, [], 'these control-plane routes import the masking json() helper');
});

test('every route handler responds through lib/http, not a bare Response.json', () => {
  // A bare Response.json() bypasses both the mask and the charset that matches
  // Express — the two things lib/http exists to guarantee.
  const offenders = files
    .filter((f) => path.basename(f) === 'route.js')
    .filter((f) => /\bResponse\.json\s*\(/.test(readFileSync(f, 'utf8')))
    .map(rel);
  assert.deepEqual(offenders, [], 'these routes call Response.json directly, bypassing the mask');
});
