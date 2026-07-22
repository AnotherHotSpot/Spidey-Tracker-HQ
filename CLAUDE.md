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
- **SDK gotcha:** `allowedTools` PRE-APPROVES and bypasses `canUseTool`. Never
  list a mutate tool there; gates/caps must live in `canUseTool`.
- **`node:sqlite` has no `.transaction()`** — use `db.exec('BEGIN')` /
  `COMMIT` / `ROLLBACK`. DB opens with `{ allowExtension: true }` (sqlite-vec).
- **Windows PowerShell 5.1 mangles UTF-8** — edit `config/os.toml` and other
  config files via `node -e "..."`, never `Set-Content`/`Get-Content`.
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
