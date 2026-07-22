// OS-level isolation for the Scout — Phase 5 of system access.
//
// The Scout is the untrusted-facing plane: it reads the raw, attacker-controlled
// web. Until now it was CAPABILITY-isolated (no HQ/system tools) but ran under
// the user's full token, so a bug in the SDK/CLI or a tool-level hijack still
// had the ambient authority to read the user's files. This module drops that
// authority for the exact process that touches hostile bytes.
//
// How it hooks in: the Claude Agent SDK runs every query() by SPAWNING a `node`
// child that executes the Claude Code CLI, talking to us over stdio. WebSearch/
// WebFetch execute inside THAT child. Node reads runtime flags from NODE_OPTIONS
// at startup, and `--permission` (Node's Permission Model) applies before any
// CLI code runs — so putting `--permission` + a tight allow-list into the env we
// hand the Scout's query() confines the web-facing child at the OS-API layer:
//   • read  → ONLY its own code (node_modules), the Claude login (auth), the
//             node runtime dir, and the OS temp dir. NOT data/hq.db, NOT the
//             vault, NOT the rest of home.
//   • write → ONLY the OS temp dir (the SDK's transient config/checkpoints).
//   • spawn / worker threads → DENIED.
// Net: a fully-hijacked Scout has no local hands — nothing to read for exfil,
// nowhere to drop a payload, no way to spawn a shell.
//
// HONEST LIMIT (see THREAT_MODEL Threat 6): --permission is enforced by the Node
// runtime, not the OS kernel. It stops JS-level and tool-level escapes and any
// payload that goes through Node's APIs, but a native memory-safety exploit of
// V8/Node that runs raw machine code can bypass it. Closing THAT gap needs a
// kernel sandbox (Windows AppContainer, a container, or a VM) — documented as
// the stronger, heavier tier, not built here. This module is the strongest tier
// cleanly reachable from Node on Windows with no admin rights and no daemon.
//
// Pure logic (no SDK import) so it stays unit-testable and keeps client.js the
// sole importer of @anthropic-ai/claude-agent-sdk.
import os from 'node:os';
import path from 'node:path';

// A NODE_OPTIONS value must survive space-splitting; quote paths with spaces
// (e.g. "C:\Program Files\nodejs"). Node's NODE_OPTIONS parser honors quotes.
// Forward slashes work on Windows in the permission model (verified).
function tok(p) {
  const norm = String(p).replace(/\\/g, '/');
  return norm.includes(' ') ? `"${norm}"` : norm;
}

/**
 * Build the Scout's file-system allow-list as Node permission flags.
 * Directory grants are recursive (a grant on <dir> covers everything under it),
 * so we list the few roots the CLI genuinely needs and nothing else.
 *
 * @param {object} p
 * @param {string} p.repoRoot  HQ repo root (only its node_modules is granted).
 * @param {string} p.home      user home (only ~/.claude is granted, for auth).
 * @param {string} p.nodeDir   the node runtime dir (its own resources/ICU).
 * @param {string} p.tmpDir    OS temp dir (SDK config/checkpoints; read+write).
 * @returns {string[]} --allow-fs-read / --allow-fs-write flags.
 */
export function scoutSandboxGrants({ repoRoot, home, nodeDir, tmpDir }) {
  const reads = [
    path.join(repoRoot, 'node_modules'), // the SDK + CLI bundle it executes
    path.join(home, '.claude'),          // the Claude login (auth) — inherent
    nodeDir,                             // node's own runtime files
    tmpDir,                              // SDK's transient config/checkpoint dir
  ];
  const writes = [
    tmpDir, // the ONLY place the Scout may write — a scratch config dir lives here
  ];
  return [
    ...reads.map((r) => `--allow-fs-read=${tok(r)}`),
    ...writes.map((w) => `--allow-fs-write=${tok(w)}`),
  ];
}

/**
 * The full NODE_OPTIONS string that hardens the Scout's spawned CLI child.
 * `--permission` turns on Node's Permission Model (deny-by-default for fs, child
 * processes, and worker threads); the grants open only what the CLI needs. Any
 * caller-supplied NODE_OPTIONS is preserved (appended after ours).
 */
export function buildScoutNodeOptions(paths, existing = '') {
  const flags = ['--permission', ...scoutSandboxGrants(paths)];
  const base = String(existing || '').trim();
  return base ? `${flags.join(' ')} ${base}` : flags.join(' ');
}

/**
 * Wrap the base env for the Scout's query() so its CLI child runs sandboxed.
 * When disabled, the env is returned unchanged (the escape hatch). Real paths
 * are resolved from the running process; `repoRoot` is injected by the caller.
 *
 * @param {object} baseEnv  the env to extend (already API-key-scrubbed).
 * @param {object} opts
 * @param {boolean} opts.enabled   false → no-op (returns baseEnv unchanged).
 * @param {string}  opts.repoRoot  HQ repo root.
 * @returns {object} env for the child (a copy; baseEnv is not mutated).
 */
export function scoutSandboxEnv(baseEnv, { enabled, repoRoot }) {
  if (!enabled) return baseEnv;
  const paths = {
    repoRoot,
    home: os.homedir(),
    nodeDir: path.dirname(process.execPath),
    tmpDir: os.tmpdir(),
  };
  return {
    ...baseEnv,
    NODE_OPTIONS: buildScoutNodeOptions(paths, baseEnv.NODE_OPTIONS),
  };
}

/** One-line posture summary for the boot log. */
export function describeScoutSandbox(enabled) {
  return enabled ? 'scout sandbox ON (--permission)' : 'scout sandbox off';
}
