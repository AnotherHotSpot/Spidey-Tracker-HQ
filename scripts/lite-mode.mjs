#!/usr/bin/env node
// Flip HQ's AI master switch — `[agent] enabled` in config/os.toml.
//
//   node scripts/lite-mode.mjs on       # lite: AI off
//   node scripts/lite-mode.mjs off      # normal: AI on
//   node scripts/lite-mode.mjs status
//
// The installers call this instead of editing the file themselves, for two
// reasons. On Windows, PowerShell 5.1 mangles UTF-8 on read-modify-write, and
// os.toml is full of non-ASCII comment punctuation — doing it in Node keeps the
// file intact. And setTomlScalar (shared with the running app, so the two can
// never disagree about the format) is surgical: it rewrites one value and
// leaves every comment, blank line and inline note exactly where it was.
import { existsSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTomlScalar } from '../backend/lib/toml-scalar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG = path.join(ROOT, 'config', 'os.toml');
const EXAMPLE = path.join(ROOT, 'config', 'os.toml.example');

const mode = (process.argv[2] || 'status').toLowerCase();
const say = (m) => console.log(`  ${m}`);

// A first install has no os.toml — start from the documented reference so the
// user's file keeps every comment explaining the knobs they might want next.
if (!existsSync(CFG) && existsSync(EXAMPLE)) copyFileSync(EXAMPLE, CFG);

const read = () => { try { return readFileSync(CFG, 'utf8'); } catch { return ''; } };

// `enabled` appears in half a dozen sections; only the one under [agent] is
// this switch. Scope the match to that block.
function currentlyOff(text) {
  const block = text.match(/(^|\n)\[agent\]\r?\n([\s\S]*?)(?=\n\[|$)/);
  return Boolean(block && /^\s*enabled\s*=\s*false/m.test(block[2]));
}

if (mode === 'status') {
  say(currentlyOff(read()) ? 'AI is OFF (lite mode).' : 'AI is on.');
  process.exit(0);
}

if (mode !== 'on' && mode !== 'off') {
  console.error('  Usage: node scripts/lite-mode.mjs on|off|status');
  process.exit(1);
}

const lite = mode === 'on';
writeFileSync(CFG, setTomlScalar(read(), 'agent', 'enabled', lite ? 'false' : 'true'), 'utf8');
say(
  lite
    ? 'Lite mode ON — [agent] enabled = false. No agent, no voice, no brain.'
    : 'Lite mode OFF — [agent] enabled = true. Restart HQ to see Spidey.'
);
