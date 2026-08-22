# HQ — project guide for contributors

HQ is a **local-first, single-user life manager**: Node.js + the built-in
`node:sqlite` (no Python anywhere), a **Next.js (App Router) + React +
shadcn/ui** frontend hosted by a custom Node server (`server.js` mounts Next),
with an optional Electron desktop shell. The UI displays as "HQ V1"; code
identifiers, `package.json`, and `data/hq.db` stay plain "HQ".

The agent layer (**Spidey**, code path `jarvis`) lives in `backend/os/` +
`components/{os,jarvis}/`. One SQLite file holds everything: `data/hq.db`.

## Invariants (violating these has caused real bugs)

- **HQ must run with no AI at all.** `[agent] enabled = false` (lite mode) is a
  supported, installer-offered configuration, not a degraded one. Every path to
  a model goes through `client.js`'s `assertAgentEnabled()` — keep it that way:
  a new model call that skips it will reach a provider on an install that chose
  not to have one. The UI mirrors the switch via `lib/agentmode.js`
  (`GET /api/os/health` → `agent`); anything agent-shaped you add to the shell
  hides behind it. `backend/test/lite-mode.test.js` pins the contract.
- **The four AI npm packages are NOT in `dependencies`.** `@anthropic-ai/claude-agent-sdk`,
  `kokoro-js`, `@huggingface/transformers` and `sherpa-onnx-node` are ~1 GB
  together and live in `hqOptionalDependencies` (npm ignores that field),
  fetched on demand by `npm run os:ai` / `npm run os:models` via
  `scripts/ai-deps.mjs`. Do not "fix" this by moving them back, and do not use
  `npm install --omit=optional` as a lite path — that also strips
  `@next/swc-*`, `@tailwindcss/oxide-*` and `lightningcss-*`, and the build dies.
  Consequence for code: **nothing may statically import them from a module Next
  bundles.** The SDK is loaded through `loadSdk()` with a
  `/* turbopackIgnore: true */` comment — without it Turbopack constant-folds
  the specifier and fails the build on any install that lacks the package. The
  other three are already confined to a worker thread or a child process; keep
  them there. Verify a change with a real lite tree (install without them, then
  `npm run build` and `npm test` — the suite must be green).
- **The default brain is a local model.** `backend/os/llm/client.js` is the only
  file that imports `@anthropic-ai/claude-agent-sdk` (the Claude lane).
  `backend/os/llm/fallback.js` is the OpenAI-compatible lane (Ollama / OpenAI /
  Gemini / custom) — plain `fetch`, no vendor SDKs. It ships **enabled**, mode
  `"auto"`, provider `ollama`, so a fresh install has a working agent with no
  account. A Claude login, when present, takes priority automatically. Both
  lanes share the same tool registry, kernel gate (mutating tools confirm), and
  `os_llm_calls` ledger. The web **Scout** and the self-update **Forge** stay
  Claude-only and error cleanly when Claude isn't configured.
- **SDK gotcha:** `allowedTools` PRE-APPROVES and bypasses `canUseTool`. Never
  list a mutate tool there; gates/caps must live in `canUseTool`.
- **`node:sqlite` has no `.transaction()`** — use `db.exec('BEGIN')` /
  `COMMIT` / `ROLLBACK`. The DB opens with `{ allowExtension: true }` (sqlite-vec).
- **Never assume a SQLite compile-time module exists.** `node:sqlite` is part of
  the Node BINARY, so its feature set is the user's, not ours: FTS5 is missing
  from 22.5–22.15 and from every 23.x. Anything optional goes in a runtime
  creator that can degrade — `backend/os/vault/keyword-index.js` (FTS5) and
  `initVectorTable()` (sqlite-vec) — **never in a `backend/migrations/*.sql`
  file**. A throwing migration doesn't just fail at runtime: `next build`
  evaluates every route module, route modules import the DB, so it kills the
  build and reports itself as `Failed to collect page data for /api/<whatever
  route the worker reached first>`. That cost a macOS user their whole install.
  `backend/lib/sqlite-caps.js` holds the probe; `HQ_NO_FTS5=1` forces the
  degraded path so it can be tested on a machine that has FTS5
  (`backend/test/vault-keyword.test.js`).
- **The installers probe, they don't compare version numbers.** `install.sh` /
  `install.ps1` / `setup.*` run a real `DatabaseSync` and fetch a private Node 24
  only if that fails. A semver gate is what let Node 23 through in the first
  place. `npm run doctor` runs the same checks and is the first thing to ask
  anyone reporting an install problem.
- **On Windows, PowerShell 5.1 mangles UTF-8** — edit `config/os.toml` and other
  config files via `node -e "..."`, not `Set-Content`/`Get-Content`.
- **OSIRIS / Spidey Map (`/osiris`) is the one big outbound-network feature**,
  and its condition is an opt-in gate: the `live` state in
  `components/osiris/OsirisConsole.tsx`. Until the user presses GO LIVE,
  `fetchEndpoint` short-circuits, mount-time probes are skipped, and the
  MapLibre map is not even mounted (mounting it fetches tiles). Do not
  "simplify" that gate away, and never add an OSIRIS fetch that bypasses
  `fetchEndpoint` without gating it on `live`. `backend/test/osiris.test.js`
  guards the rest (no telemetry, no second LLM provider inside the vendored
  tree, namespaced `/api/osiris` paths).
- **Never weaken `backend/osiris/ssrf-guard.js`** (the `lib/osiris/ssrf-guard.ts`
  path is a typed re-export). It stops the RECON scanner from being pointed at
  loopback, the LAN, or cloud metadata; `runScan` calls it internally so no
  caller can skip it, and the withheld scan types (`deep`, `ports`, `banner`,
  `traceroute`) stay withheld.
- **The OSIRIS map has two traps that both present as a BLACK MAP with no error.**
  (1) Some Electron renderers fire zero `requestAnimationFrame` callbacks while
  reporting a healthy WebGL2 context; the watchdog in
  `components/osiris/OsirisMap.tsx` takes over with a timer-driven render loop
  and must not be removed. (2) `maplibre-gl` is pinned to **5.24.0 exactly** —
  v6 loads its worker from an `import.meta.url` path Turbopack cannot serve.
  Never put `maplibre-gl` in `transpilePackages` either.
- **TypeScript is enabled for the vendored OSIRIS tree only** (`tsconfig.json`:
  `allowJs` on, `checkJs` off, `strict` applies to the `.ts/.tsx` under
  `components/osiris`, `lib/osiris`, `app/api/osiris`). Pin `typescript` to
  **5.x** — Next 16's type-check step cannot load the 7.x native port.
- **The agent face model is user-supplied and not bundled.** Drop a rigged
  `.glb`/`.gltf`/`.obj` at `[face] model_path` in `config/os.toml`; a stand-in
  renders otherwise. Model files are gitignored (per-machine, often licensed).
  Face render code is `components/jarvis/holoRenderer.js`.
- Vault writes from the app go through `backend/os/vault/writer.js` (the vault's
  `HQ/` folder only, never deletes, diffs first).
- All HQ/OS tables are `os_`-prefixed; `os_events` is append-only
  (trigger-enforced).
- Bump `package.json` version with every change batch (minor = features,
  patch = fixes) — the sidebar shows it live.

## Verify before calling anything done

- `npm test` (`node --test`, `backend/test/*.test.js`) must stay green. `pretest`
  runs the full build, so a green test run implies a clean build.
- `npm run build` must be clean. **Read the exit code, not the log:** `next build`
  prints "✓ Compiled successfully" and *then* runs the TypeScript check, so a type
  error can leave that success line in the log while the build exits 1. Use
  `npm run build > log 2>&1; echo $?`.
- Two builds can't run at once — `next build` takes a lock and wipes `.next`.
- Manual runs against a scratch DB: set `HQ_DB` to a scratch path and `PORT` to a
  spare port — never clobber the real `data/hq.db`.

## Privacy rules for this repo

HQ is offline-first. The AI runs locally by default (Ollama); it only reaches a
third party if the user attaches a hosted brain with their own key. The other
permitted external calls are: the Today-tab news RSS, the keyless Open-Meteo
weather widget, Broadcastify/OpenMHz audio the user explicitly plays, map
tiles/routing when a map is open, and the OSIRIS OSINT sources **after** the user
presses GO LIVE. Do not add telemetry, analytics, or any other network calls.
Never commit `data/`, `.env`, `config/os.toml`, or anything containing a real
name, location, or credentials — sample/seed and test data must stay fictional.
