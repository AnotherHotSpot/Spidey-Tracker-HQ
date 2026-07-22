// Process-wide singletons.
//
// WHY THIS EXISTS (do not remove without reading):
//
// HQ runs one process, but that process has TWO module graphs. server.js loads
// backend/* through Node's ESM loader; Next.js BUNDLES the same relative
// imports into its route handlers. A relative import is therefore not a shared
// instance — `import { db } from '@/backend/db'` inside app/api/**/route.js
// gives you a *private copy* of that module, with its own top-level state.
//
// This was measured, not assumed: a probe module stamped by server.js read back
// as unstamped from a route handler, and backend/db.js opened a second SQLite
// connection to the same file.
//
// Unfixed, that forks every piece of in-memory state in the agent layer, and
// each fork is a silent, subtle bug rather than a crash:
//   • os/ws.js       — the kernel's broadcast() would find wss === null in
//                      Next's copy, so streamed agent tokens never reach the UI
//   • os/protocols.js— voice would flip Content Protocol on the server's copy
//                      while the API masked responses off Next's copy, so real
//                      data would keep flowing to screen shares
//   • os/voice/index — /api/os/tts would call a synthesize() with no worker
//   • os/agent/kernel— voice and HTTP would hold different sessions, so a
//                      spoken mutate could never be confirmed in the browser
//   • db.js          — two connections, and sqlite-vec loaded twice
//
// serverExternalPackages (next.config.mjs) solves this for node_modules
// packages, but it keys off package names and cannot cover relative imports.
// So stateful modules park their state here instead: globalThis is shared by
// both graphs, and it also survives Next's dev-time HMR module reloads (the
// same reason the Prisma-client-on-globalThis pattern exists).
//
// RULE: any backend module holding mutable top-level state that both a route
// handler and the server (voice/cron/ws) can touch MUST route it through
// singleton(). Pure functions and constants need nothing.
const KEY = Symbol.for('hq.runtime');

globalThis[KEY] ??= Object.create(null);
const registry = globalThis[KEY];

/**
 * Get-or-create a process-wide singleton.
 * `factory` runs at most once per process, no matter which graph gets there
 * first — so module side effects (opening the DB, applying schema) happen once.
 */
export function singleton(name, factory) {
  if (!(name in registry)) registry[name] = factory();
  return registry[name];
}

/** True if `name` has already been created. For diagnostics/tests. */
export const hasSingleton = (name) => name in registry;

/** Drop a singleton. Tests only — never call this from app code. */
export function resetSingleton(name) {
  delete registry[name];
}
