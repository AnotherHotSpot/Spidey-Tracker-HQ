// Perf budget: guards the "lightweight" win so future changes don't silently
// regress it. Run after `npm run build`:  node backend/perf-budget.mjs
// Fails (exit 1) if the shared first-load bundle or total JS blows past budget.
//
// RE-BASELINED for Next.js. The old numbers (firstPaint 360, total 1300) were
// measured against Vite's output and are NOT portable:
//
//   Vite     first paint = index-*.js, one eager chunk        301 KB
//            total JS across all chunks                      1168 KB
//   Next     no single "index" chunk exists. It splits per route and shares a
//            framework/runtime set across every page, and ships its own router
//            and RSC client that Vite never had.
//            shared by every page                             445 KB
//            total JS across .next/static/chunks             1650 KB
//
// So the shape of the measurement changed, not just the number. Forcing Next to
// hit 1300 would be cargo-culting a figure from a bundler that is gone.
//
// Be clear-eyed about the delta: Next costs ~144 KB more before any route code
// runs (445 vs 301) and ~480 KB more in total. That is the framework's own
// weight — React, the router, the RSC client — not a leak. It was measured, and
// it is the price of the move.
//
// What these numbers protect: three.js (~637 KB) and Leaflet (~159 KB) must
// stay LAZY. Verified at the time of writing — neither is in rootMainFiles, so
// only /jarvis and /map pay for them. That is exactly what sharedKB guards, and
// why a total-only budget would not be enough.
import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chunks = path.join(root, '.next', 'static', 'chunks');
const manifest = path.join(root, '.next', 'build-manifest.json');

// Budgets in KB.
//   sharedKB — the chunks every page loads (build-manifest rootMainFiles). The
//              closest analogue to the old "first paint": what you pay before
//              any route code runs. Guards against a heavy import leaking into
//              the shell or a shared component. Still 445 measured — the shadcn
//              adoption below did NOT touch first-paint.
//   totalKB  — every chunk. Lazy route chunks (three.js, Leaflet) count here
//              but not against sharedKB, exactly as before.
//
// RE-BASELINED for the shadcn migration (Phase 5b): converting the app's forms
// to the vendored Radix primitives (Button/Card/Badge/Input/Textarea/Select)
// added Select's listbox/popper code to the per-route chunks of the ~9 form
// pages. Measured total went 1650 -> 1979; shared held at 445. This is intended
// feature weight on lazily-loaded route chunks, not a shell regression — the
// budget that protects UX (sharedKB) is unchanged. total set to 2100 (~6% over
// 1979): tight enough to still catch three.js/Leaflet leaking out of /jarvis
// and /map into the shared set, which is what actually matters.
const BUDGET = { sharedKB: 510, totalKB: 2100 };

if (!existsSync(chunks)) {
  console.error('perf-budget: no build found — run `npm run build` first.');
  process.exit(1);
}

/** Every .js under .next/static/chunks, recursively (Next nests them). */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.name.endsWith('.js') ? [p] : [];
  });
}

const files = walk(chunks);
const kb = (f) => Math.round(statSync(f).size / 1024);
const rows = files
  .map((f) => ({ f: path.relative(chunks, f), kb: kb(f) }))
  .sort((a, b) => b.kb - a.kb);

const total = rows.reduce((s, r) => s + r.kb, 0);

// Ask Next which chunks are shared rather than guessing from filenames.
// Turbopack emits opaque hashes (1-ov__2pajdip.js), so a main|framework|webpack
// regex matches almost nothing — the first cut of this file reported 10 KB
// against a 420 KB budget, a tripwire that could never fire. build-manifest's
// rootMainFiles is Next's own list of what every page loads.
const rootMainFiles = JSON.parse(readFileSync(manifest, 'utf8')).rootMainFiles || [];
const sharedFiles = new Set(rootMainFiles.map((f) => path.relative('static/chunks', f)));
const shared = rows.filter((r) => sharedFiles.has(r.f)).reduce((s, r) => s + r.kb, 0);

if (!rootMainFiles.length) {
  console.error('perf-budget: build-manifest has no rootMainFiles — the shared check would pass vacuously.');
  process.exit(1);
}

console.log('Largest chunks:');
for (const r of rows.slice(0, 8)) console.log(`  ${String(r.kb).padStart(5)} KB  ${r.f}`);
console.log(`  … ${rows.length} chunks total`);
console.log(`\nShared (every page): ${shared} KB  (budget ${BUDGET.sharedKB})`);
console.log(`Total JS:            ${total} KB  (budget ${BUDGET.totalKB})`);

const fails = [];
if (shared > BUDGET.sharedKB) fails.push(`shared ${shared}KB > ${BUDGET.sharedKB}KB`);
if (total > BUDGET.totalKB) fails.push(`total ${total}KB > ${BUDGET.totalKB}KB`);

if (fails.length) {
  console.error('\nPERF BUDGET EXCEEDED:\n  ' + fails.join('\n  '));
  process.exit(1);
}
console.log('\n✓ within perf budget');
