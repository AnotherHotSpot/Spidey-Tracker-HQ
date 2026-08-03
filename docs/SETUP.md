# Setting up HQ

The short version is on the [README](../README.md): run `setup.ps1` (Windows)
or `./setup.sh` (macOS/Linux), and the first-run wizard in the app handles the
rest. This page covers what the wizard actually does, the manual equivalents,
and troubleshooting.

## What you need

| Software | Required? | Why |
| --- | --- | --- |
| Node.js 22.5+ (24 LTS recommended) | **Yes** | Runs everything — server, UI build, SQLite (built into Node). |
| Git | Only to clone | You can also download the repo as a ZIP. |
| A Claude subscription **or** Anthropic API key **or** [Ollama](https://ollama.com) | Only for Jarvis | The optional AI agent. With Ollama it runs free and fully local; skip all three and HQ is 100% offline. |
| An Apple Developer account | Only for Apple Music | The Music tab's full library player. Embeds work without it. |

Nothing else: no Python, no compilers, no database server, no Docker.

## What the setup wizard does

On first launch (no completed setup recorded in the database), HQ opens a
full-screen wizard instead of the dashboard. Each step writes through the same
settings the normal UI uses:

| Step | What it writes | Change it later in |
| --- | --- | --- |
| Your name | `user_name` setting (greetings, `{my_name}` in email templates) | Settings |
| Weather location + unit | `weather_location`, `weather_unit` settings | Settings |
| Sample data | Runs the seeder (fictional classes/tasks/habits/budget) | `npm run reset` wipes everything |
| Jarvis | `[llm] prefer` in `config/os.toml`; an API key (if you chose one) goes into `.env`; the **local model** choice sizes an Ollama model to your RAM, starts downloading it, and records the tag in `[llm.fallback] model` | Jarvis ▸ Settings / the files themselves |
| Jarvis's face | Saves an uploaded `.glb`/`.gltf`/`.obj` head as `frontend/public/models/alfred.<ext>` (served live — no rebuild) | Replace or delete that file; see `frontend/public/models/README.md` |
| Voice models | Downloads ~600 MB of local speech models into `data/os/models/`, then sets `[voice] enabled = true` | `config/os.toml` |

Skipping every step is fine — HQ runs with defaults ("there" as your name, no
weather location, empty dashboard, no agent, no voice).

## Jarvis: the three auth modes

- **Claude subscription (default):** install [Claude Code](https://claude.com/claude-code),
  run `claude` once in any terminal, and sign in with your Claude account.
  HQ rides that login — no API key, no separate billing.
- **API key:** create a key at console.anthropic.com and paste it into the
  wizard (or put `ANTHROPIC_API_KEY=sk-ant-...` in `.env` and set
  `[llm] prefer = "api"` in `config/os.toml`). Pay-as-you-go; the
  `/os/usage` page tracks spend and enforces the caps in `config/os.toml`.
- **Free local model (no account at all):** install [Ollama](https://ollama.com).
  `[llm.fallback]` ships enabled in mode `auto`, so whenever no Claude login is
  present Jarvis talks to Ollama at `127.0.0.1:11434` instead — nothing leaves
  your machine. The one-line installer sets this up for you on machines without
  a Claude login (including the model download); the wizard's "local model"
  choice does the same and sizes the model to your RAM (12 GB+ →
  `granite4.1:8b`, under → `llama3.2:3b`). Add a Claude login later and it
  takes priority automatically — no config change needed.

## Voice

Voice is fully local — wake word, VAD, Whisper speech-to-text, and TTS all run
on your machine; raw audio never touches disk and never leaves the machine.
The models are the only download: `npm run os:models` (or the wizard's Voice
step). Voice starts with the server, so enabling it takes effect on the next
launch of the app.

## Troubleshooting

**`node: command not found` right after installing Node** — open a new
terminal; PATH changes only apply to new sessions.

**The wizard doesn't appear** — it only shows while `setup_complete` is unset
in the database. A database from a previous install counts as set up; run
`npm run reset` for a truly fresh start (this wipes all data).

**Port 8787 already in use** — something else owns the port. Create `.env`
with `PORT=8788` (any free port) and relaunch.

**Voice models download fails** — the download comes from the sherpa-onnx
GitHub releases and Hugging Face; check your connection and re-run
`npm run os:models` (it resumes — finished models are skipped). The archive
step needs `tar`, which Windows 10+, macOS, and Linux all ship by default.

**Jarvis says no login found** — run `claude` in a terminal and complete the
sign-in, then try again (no restart needed). For the API-key mode, make sure
the key starts with `sk-ant-` and is in `hq/.env`.

**Weather shows nothing** — set a location in Settings (a plain city like
`Springfield, IL` works best), or allow browser geolocation when the Today
page asks.

**I want HQ on my phone** — set `HQ_HOST=0.0.0.0` in `.env`. Read the
[Security & privacy](../README.md#security--privacy) section first: every
device on your network can then reach HQ.

## More

- [Architecture](os/ARCHITECTURE.md) — how the server, agent layer, and UI fit together.
- [Runbook](os/RUNBOOK.md) — operating the agent layer.
- [Threat model](os/THREAT_MODEL.md) — the security analysis behind the defaults.
