# Setting up HQ

The short version is on the [README](../README.md): run the one-line installer,
or clone and run `./setup.sh` (macOS/Linux) / `setup.ps1` (Windows). This page
covers the AI model setup in detail, how to attach a different brain, voice, and
troubleshooting.

## What you need

| Software | Required? | Why |
| --- | --- | --- |
| Node.js 24 LTS (22.16+ works) | **Yes** | Runs everything — server, UI build, SQLite (built into Node, which is why the version matters: see [Node versions](#node-versions-and-why-they-matter)). The one-line installer brings a private copy if yours can't run HQ. |
| [Ollama](https://ollama.com) | For the AI, by default | The free, local brain. `npm run os:model` installs it and pulls the model for you. Skip the AI entirely and HQ is a 100% offline dashboard — see [Lite mode](#lite-mode-no-ai). |
| A Claude / OpenAI / Gemini account | Only if you want a hosted brain | Optional alternatives to the local model — see [Choosing the brain](#choosing-the-brain). |
| An Apple Developer account | Only for Apple Music | The Music tab's full library player. Embeds work without it. |

Nothing else: no Python, no compilers, no database server, no Docker, no admin
rights. Full disk/RAM figures per tier are in the
[README's system requirements](../README.md#system-requirements); the short
version is ~1.1 GB with no AI, ~9.2 GB with the local model, ~11 GB with voice.

## Lite mode (no AI)

HQ has one AI master switch, `[agent] enabled` in `config/os.toml`. With it off
there is no agent, no voice, no nightly brain, no AI-assisted résumé/syllabus
import and no map analyst — and, crucially, nothing *tries*: every model path
checks that switch first and refuses cleanly, so no provider is ever contacted
and no model is ever loaded. Everything else in HQ is untouched.

The installers ask for this up front, so choosing **None** means the ~8 GB of
Ollama, model weights and AI packages is never downloaded in the first place.
And choosing it is not a one-way door: **Settings ▸ AI** in the app, or
`npm run os:setup` in a terminal, switches lanes later — and only the "install
Ollama" answer downloads anything.

```bash
npm run os:setup      # pick a brain: none / Claude / Ollama / another endpoint
npm run os:lite       # turn the AI off
npm run os:lite-off   # turn it back on (you already have a brain)
npm run os:model      # install the free local brain AND turn it back on
```

**Settings ▸ AI** writes the same config key, alongside the brain picker.
Restart HQ after changing it. Your data is never involved either way — the
switch only decides whether HQ has a brain, not what it remembers.

## Node versions, and why they matter

HQ has no native database dependency: it uses `node:sqlite`, which is compiled
into the Node binary. That makes the Node build itself part of HQ's runtime, and
it moved twice:

| Node | `node:sqlite` | FTS5 | HQ |
| --- | --- | --- | --- |
| < 22.13 | needs `--experimental-sqlite` | no | won't start |
| 22.13 – 22.15 | yes | no | runs; vault keyword search degraded |
| **22.16+** | yes | **yes** | fully supported |
| 23.x | yes | **no** | runs; vault keyword search degraded |
| **24 LTS+** | yes | yes | **recommended** |

"Degraded" means one thing only: the AI vault's keyword leg falls back from
ranked full-text search to substring matching. Nothing else in HQ uses FTS5, and
lite mode never touches it at all.

This is why the installers **probe** rather than compare version numbers — they
open a database and create a table, and fetch a private Node 24 only if that
fails. `npm run doctor` runs the same checks against your machine and prints
what it finds.

### Why the AI packages aren't installed by default

Four npm packages exist only to serve the AI, and together they are about half
of `node_modules`:

| Package | Size | Needed for |
| --- | --- | --- |
| `@anthropic-ai/claude-agent-sdk` | 250 MB | the Claude lane only |
| `kokoro-js` | 375 MB | voice TTS |
| `@huggingface/transformers` | 350 MB | vault embeddings, Kokoro's runtime |
| `sherpa-onnx-node` | 40 MB | wake word, speech-to-text, VAD |

None is needed to run HQ, and none is needed for the *default* agent either —
the shipped brain is a local Ollama reached over plain `fetch`. So they live in
`hqOptionalDependencies` in `package.json` (a field npm ignores) and are fetched
on demand by `npm run os:ai` and `npm run os:models`. Every install is ~1 GB
smaller for it.

If you update HQ by re-running the installer, it calls
`node scripts/ai-deps.mjs ensure` afterwards, which puts back exactly the
packages your machine is configured for — so a working voice setup survives an
update. `npm run os:ai-check` lists what's present.

## The local AI model (default)

HQ's agent ships pointed at a **free, fully-local** model served by
[Ollama](https://ollama.com) — no account, no API key, and nothing leaves your
machine. One command sets it up:

```bash
npm run os:model
```

That script (`scripts/ollama-setup.mjs`) is idempotent and does the whole
"boot up + download" for you:

1. **Finds or installs Ollama.** If it's not on your machine it tries
   `winget` (Windows), `brew` (macOS), or the official install script (Linux).
   If it can't install automatically it prints the one-line command and stops
   cleanly — install Ollama and re-run.
2. **Starts the Ollama server** if it isn't already running.
3. **Picks the right model for your RAM** — `granite4.1:8b` on machines with
   12 GB+, `llama3.2:3b` under that. Override it: `npm run os:model -- <tag>`
   (e.g. `npm run os:model -- qwen3.5:9b`).
4. **Downloads the model** (a few GB — this is the one big fetch).
5. **Records the choice** in `config/os.toml` so the agent lane targets exactly
   what was pulled.

The one-line installer and `setup.sh` / `setup.ps1` run this for you, so a fresh
install already has a working agent. Re-run `npm run os:model` any time to pull
a bigger/different model or repair the setup.

> **Why `granite4.1:8b`?** It won HQ's tool-calling bake-off: disciplined
> function calling over HQ's large tool surface without a separate "thinking"
> pass. Reasoning models (e.g. `qwen3.5`) work too but need
> `reasoning_effort = "none"` in `[llm.fallback]` to stay responsive.

## Choosing the brain

Everything about which model runs the agent is two blocks in `config/os.toml`:
`[llm]` (the Claude lane) and `[llm.fallback]` (everything OpenAI-compatible —
Ollama, OpenAI, Gemini, or a custom endpoint). No code changes.

### Stay local (default)

Nothing to do — `[llm.fallback]` ships `enabled = true`, `mode = "auto"`,
`provider = "ollama"`. With no Claude login the local model runs every turn.

### Use Claude

Install [Claude Code](https://claude.com/claude-code), run `claude` once in any
terminal, and sign in. HQ detects the login and **it takes priority over the
local model automatically** — no config change. Prefer pay-as-you-go? Put
`ANTHROPIC_API_KEY=sk-ant-...` in `.env` and set `[llm] prefer = "api"`.

### Use OpenAI or Gemini

In `config/os.toml`:

```toml
[llm.fallback]
enabled = true
mode = "force"          # force = always use this provider, even if Claude is set up
provider = "openai"     # or "gemini"
# model = "gpt-4o-mini" # or "gemini-2.5-flash" — omit to use the preset default
```

Then add the key to `.env` — `OPENAI_API_KEY=sk-...` or `GEMINI_API_KEY=...`.
(Gemini is reached through its OpenAI-compatibility endpoint, so no extra SDK.)

### Use a custom / self-hosted endpoint

Anything that speaks the OpenAI chat-completions protocol — LM Studio,
llama.cpp's server, vLLM, a gateway:

```toml
[llm.fallback]
enabled = true
mode = "force"
provider = "custom"
base_url = "http://127.0.0.1:1234/v1"
model = "your-model"
# api_key_env = "MY_KEY"   # names an env var in .env, if the endpoint needs one
```

### auto vs force

- `mode = "auto"` — the fallback runs **only when Claude is unavailable**. With
  no Claude login that's every turn; add a login later and Claude takes over.
  Best if you might use both.
- `mode = "force"` — **always** use the fallback provider, even when a Claude
  login exists. Use this to pin HQ to Ollama/OpenAI/Gemini deliberately.

Either way the same tools, confirmation gates, and `/os/usage` ledger apply. The
web Scout and the self-update Forge stay Claude-only and simply error if Claude
isn't configured.

## Voice

Voice is fully local — wake word, speech-to-text, and text-to-speech all run on
your machine; raw audio never touches disk and never leaves the machine. One
command fetches everything it needs, once:

```bash
npm run os:models        # note the plural — voice packages + models, not the LLM
```

That's ~1.8 GB in two parts: the three speech npm packages (~765 MB) and the
four models (~1.06 GB — Parakeet STT 633 MB, Kokoro TTS 330 MB, Piper 77 MB,
wake word 20 MB). Both steps are idempotent, so re-running skips what's there.

Then set `[voice] enabled = true` in `config/os.toml` and relaunch. Click the
mic orb to arm it; say the wake word to interrupt mid-sentence. Mutations are
read back for a spoken yes/no (silence cancels, never confirms).

Voice needs the agent: with `[agent] enabled = false` the listener does not
start at all, and HQ says so at boot rather than loading a gigabyte of models
to reach something that would refuse.

## Your name, weather, and other profile bits

There's no separate setup wizard — HQ opens straight to the dashboard. Set your
name (used in greetings and `{my_name}` email templates), weather location, and
everything else under **Settings**. Load fictional sample data any time with
`npm run seed`, or wipe everything with `npm run reset`.

## Troubleshooting

**Start with `npm run doctor`.** It checks the runtime, lists what HQ installed
and where, and reports which brain is actually reachable — most of the entries
below are things it names outright.

**The build fails with `Failed to collect page data for /api/<something>`** —
that is Next.js reporting *where* it was when something else threw. Next
evaluates every route module during a build, and HQ's route modules open the
database, so a database-layer problem is reported against whichever route the
build worker happened to reach first. The real error is a few lines above it in
the log. `npm run doctor` names it directly.

**`[os] migration 003_os_vault.sql failed: no such module: fts5`** — your Node
was built without SQLite's FTS5 (see [Node versions](#node-versions-and-why-they-matter)).
HQ 1.6 and later create that index at runtime and fall back to substring search
instead of failing; if you are seeing this, update HQ, or install Node 24 LTS
and re-run `./setup.sh`.

**`ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`** — Node older than 22.13. Install
Node 24 LTS, or re-run the one-line installer and let it fetch a private copy
into the HQ folder.

**`node: command not found` right after installing Node** — open a new terminal;
PATH changes only apply to new sessions.

**Port 8787 already in use** — create `.env` with `PORT=8788` (any free port) and
relaunch.

**The agent says it can't reach a model** — open **Settings ▸ AI**: it shows
which lane is selected and what is missing from it. From a terminal,
`npm run os:setup` offers the same choices, and `npm run doctor` reports
whether Ollama is answering and whether a Claude login or key was found.

**Spidey, voice and the OS tabs are missing from the sidebar** — this install is
in lite mode. HQ prints `posture: LITE` at boot and `/api/os/health` reports
`"agent": false`. Turn it back on in **Settings ▸ AI** (which also
says what that lane still needs), or run `npm run os:setup`, then restart.

**"needs the @anthropic-ai/claude-agent-sdk package"** — you have a Claude login
but not the SDK, which isn't installed by default. Run `npm run os:ai`. Or
ignore it and stay on the local lane — Ollama needs no SDK.

**`ollama pull` is slow / failed** — it's a multi-GB download; check your
connection and re-run `npm run os:model` (it resumes and skips finished layers).

**Voice models download fails** — the download comes from GitHub releases and
Hugging Face; check your connection and re-run `npm run os:models` (finished
models are skipped). The archive step needs `tar`, which Windows 10+, macOS, and
Linux all ship.

**Weather shows nothing** — set a location in Settings (a plain `City, State`
works best), or allow browser geolocation when the Today page asks.

**I want HQ on my phone** — set `HQ_HOST=0.0.0.0` in `.env`. Read the
[Security & privacy](../README.md#security--privacy) section first: every device
on your network can then reach HQ.

## More

- [Architecture](os/ARCHITECTURE.md) — how the server, agent layer, and UI fit together.
- [Runbook](os/RUNBOOK.md) — operating the agent layer.
- [Threat model](os/THREAT_MODEL.md) — the security analysis behind the defaults.
