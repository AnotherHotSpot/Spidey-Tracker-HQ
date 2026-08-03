# HQ — Claude Code project rules

HQ is a **local-first, single-user life manager**: Node.js + built-in
`node:sqlite` (no Python anywhere), a **Next.js (App Router) + React +
shadcn/ui** frontend hosted by a custom Node server (`server.js` mounts Next),
optional Electron shell. **Jarvis** (HQ/OS) is the agent layer:
`backend/os/` + `components/{os,jarvis}/`. One SQLite file: `data/hq.db`.

## Invariants (violating these has burned us before)

- **Claude auth defaults to a Claude subscription, not an API key.**
  `backend/os/llm/client.js` is the ONLY file importing
  `@anthropic-ai/claude-agent-sdk`. Any `ANTHROPIC_API_KEY` is scrubbed from
  the agent env unless `[llm] prefer = "api"` is set in `config/os.toml`.
  **Amendment (v0.75.0):** a second lane exists — `[llm.fallback]` routes turns
  to an OpenAI-compatible endpoint (Ollama/OpenAI/Gemini/custom) via
  `backend/os/llm/fallback.js` (plain fetch, no vendor SDKs). In THIS public
  distribution it ships **enabled, mode "auto", provider ollama** so Jarvis
  works with no subscription; a Claude login always takes priority. The
  Claude-lane rules above still hold verbatim, both lanes share the kernel gate
  + `os_llm_calls` ledger, and the Scout/Forge never fall back. The setup
  wizard's "local" choice sizes the Ollama model to RAM and auto-pulls it.
- **SDK gotcha:** `allowedTools` PRE-APPROVES and bypasses `canUseTool`. Never
  list a mutate tool there; gates/caps must live in `canUseTool`.
- **`node:sqlite` has no `.transaction()`** — use `db.exec('BEGIN')` /
  `COMMIT` / `ROLLBACK`. DB opens with `{ allowExtension: true }` (sqlite-vec).
- **Windows PowerShell 5.1 mangles UTF-8** — edit `config/os.toml` and other
  config files via `node -e "..."`, never `Set-Content`/`Get-Content`.
- **OSIRIS (v0.75.0) is the one big outbound-network exception**, and its
  condition is the opt-in gate: the `live` state in
  `components/osiris/OsirisConsole.tsx`. Until the user presses GO LIVE,
  `fetchEndpoint` short-circuits, mount-time probes are skipped, and the
  MapLibre map is not even mounted (mounting it fetches tiles). Do not
  "simplify" that gate away, and never add an OSIRIS fetch that bypasses
  `fetchEndpoint` without gating it on `live`. `backend/test/osiris.test.js`
  guards the rest (no telemetry, no second LLM provider, namespaced API paths).
- **Never weaken `backend/osiris/ssrf-guard.js`** (the `lib/osiris/ssrf-guard.ts`
  path is a typed re-export). It stops the RECON scanner from being pointed at
  loopback, the LAN, or cloud metadata; `runScan` calls it internally so no
  caller can skip it, and the withheld scan types (`deep`, `ports`, `banner`,
  `traceroute`) stay withheld.
- **The OSIRIS map has two traps that both present as a BLACK MAP with no
  error.** (1) Some Electron renderers fire zero rAF callbacks while reporting
  a healthy WebGL2 context; the watchdog in `components/osiris/OsirisMap.tsx`
  takes over with a timer-driven render loop and must not be removed.
  (2) `maplibre-gl` is pinned to **5.24.0 exactly** — v6 loads its worker from
  an `import.meta.url` path Turbopack cannot serve. Never put `maplibre-gl` in
  `transpilePackages` either; that breaks the build on its worker bootstrap.
- **TypeScript exists for the vendored OSIRIS tree only** (`tsconfig.json`:
  `allowJs` on, `checkJs` off, `strict` applies to the .ts/.tsx under
  `components/osiris`, `lib/osiris`, `app/api/osiris`). Pin `typescript` to
  **5.x** — Next 16's type-check step cannot load the 7.x native port.
- **OSIRIS must never assume a location.** The map opens on the saved
  `osiris.home` (localStorage, written by the SET button in ViewPresets) or
  the whole globe — never a hardcoded city.
- **The Jarvis face is a still sculpt** — no blink, no mouth/jaw animation;
  ember is the only theme. Looks live in `LOOK.big`/`LOOK.mini` +
  `THEMES.ember` in `components/jarvis/holoRenderer.js`.
- Vault writes from the app go through `backend/os/vault/writer.js` (the
  vault's HQ/ folder only, never deletes, diffs first).
- All HQ/OS tables are `os_`-prefixed; `os_events` is append-only
  (trigger-enforced).
- Bump `package.json` version with every change batch (minor = features,
  patch = fixes) — the sidebar shows it live.

## Verify before calling anything done

- `npm test` (node --test, `backend/test/*.test.js`) must stay green.
- `npm run build` must be clean; the server serves the built `.next` (plus
  `/models/` live from `frontend/public/models`).
- Manual runs against a scratch DB: set `HQ_DB` to a scratch path and `PORT`
  to a spare port — never clobber the real `data/hq.db`.

## Privacy rules for this repo

HQ is offline-first. The only permitted external calls are: the Today-tab
news RSS fetch, the keyless Open-Meteo weather widget, Broadcastify/OpenMHz
audio the user explicitly plays, map tiles/routing when the Map tab is open,
and the Anthropic API/SDK when the user has enabled Jarvis. Do not add
telemetry, analytics, or any other network calls. Never commit `data/`,
`.env`, `config/os.toml`, or anything containing a user's real name,
location, or credentials — sample/seed data must stay fictional.
