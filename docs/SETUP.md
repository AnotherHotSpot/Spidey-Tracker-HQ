# Setting up HQ

The short version is on the [README](../README.md): run the one-line installer,
or clone and run `./setup.sh` (macOS/Linux) / `setup.ps1` (Windows). This page
covers the AI model setup in detail, how to attach a different brain, voice, and
troubleshooting.

## What you need

| Software | Required? | Why |
| --- | --- | --- |
| Node.js 22.5+ (24 LTS recommended) | **Yes** | Runs everything — server, UI build, SQLite (built into Node). The one-line installer brings a private copy if you don't have one. |
| [Ollama](https://ollama.com) | For the AI, by default | The free, local brain. `npm run os:model` installs it and pulls the model for you. Skip the AI entirely and HQ is a 100% offline dashboard. |
| A Claude / OpenAI / Gemini account | Only if you want a hosted brain | Optional alternatives to the local model — see [Choosing the brain](#choosing-the-brain). |
| An Apple Developer account | Only for Apple Music | The Music tab's full library player. Embeds work without it. |

Nothing else: no Python, no compilers, no database server, no Docker.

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
your machine; raw audio never touches disk and never leaves the machine. The
speech models are a one-time download:

```bash
npm run os:models        # note the plural — voice models, not the LLM
```

Then set `[voice] enabled = true` in `config/os.toml` and relaunch. Click the
mic orb to arm it; say the wake word to interrupt mid-sentence. Mutations are
read back for a spoken yes/no (silence cancels, never confirms).

## Your name, weather, and other profile bits

There's no separate setup wizard — HQ opens straight to the dashboard. Set your
name (used in greetings and `{my_name}` email templates), weather location, and
everything else under **Settings**. Load fictional sample data any time with
`npm run seed`, or wipe everything with `npm run reset`.

## Troubleshooting

**`node: command not found` right after installing Node** — open a new terminal;
PATH changes only apply to new sessions.

**Port 8787 already in use** — create `.env` with `PORT=8788` (any free port) and
relaunch.

**The agent says it can't reach a model** — run `npm run os:model` and make sure
Ollama is running (`ollama list` should succeed). If you switched to a cloud
provider, check that the key is in `.env` and the `[llm.fallback] provider`
matches it.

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
