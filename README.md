# HQ — Local-first Life Manager 🕸️

A **local-first, single-user** life dashboard that unifies your class schedule,
calendar, budget, tasks, habits, résumé, job hunt, and class-attendance
tracking — with an **optional AI voice agent that runs on a free local model**.
Everything lives on your machine in one SQLite file. **No cloud backend, no
accounts, no telemetry.**

The AI (**Spidey**) works out of the box on a local model via
[Ollama](https://ollama.com) — nothing leaves your machine, no API key, no
bill. Prefer Claude, OpenAI, or Gemini? Attach any of them in one step
(see [Choosing the brain](#choosing-the-brain)). Don't want an AI at all?
[Lite mode](#lite-mode--hq-without-the-ai) leaves it out entirely — same app,
~8 GB less, and you can add it later.

## Install — one line, that's it

Nothing to pre-install: no Git, no Node.js. The installer asks **one** question —
which brain, if any (see [Lite mode](#lite-mode--hq-without-the-ai)) — and asks
it up front, so you can walk away while it works.

**macOS / Linux** — paste into a terminal:
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.sh)"
```

**Windows** — paste into PowerShell (right-click Start → "Terminal"):
```powershell
irm https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.ps1 | iex
```

The installer:

1. downloads HQ into a single folder (`~/HQ`, or `%USERPROFILE%\HQ` on Windows);
2. checks that your Node.js can run HQ, and brings along a private copy of
   Node 24 if it can't (no admin rights — it lives inside the HQ folder and
   touches nothing else);
3. **asks which brain you want** — and three of the four answers download
   nothing at all:

   | | What it costs | What it is |
   | --- | --- | --- |
   | **None** | nothing | Lite mode. HQ complete, no AI. |
   | **Claude** | ~250 MB, no model | Uses the Claude account you already have. |
   | **Ollama** | ~5 GB, or **0** if you already have it | Free, fully local, no account. |
   | **Another endpoint** | nothing | OpenAI, Gemini, LM Studio, any OpenAI-compatible URL. |

4. installs dependencies and builds the app;
5. sets up the brain you picked (this is the only step that can download a
   model, and only if you asked for Ollama);
6. makes a double-clickable launcher (an **HQ** app in `~/Applications` on
   macOS, an **HQ** shortcut on your Desktop on Windows, an app-menu entry on
   Linux), opens HQ, and prints exactly what it put where.

Skip the question with `HQ_BRAIN=none|claude|ollama|endpoint` (`$env:HQ_BRAIN`
on Windows) set beforehand. Nothing is permanent — **Settings ▸ AI** switches
brains later, or run `npm run os:setup` for the same menu.

Re-running the same line later **updates** HQ in place — your data and settings
are never touched (they live in gitignored files: `data/hq.db`, `.env`,
`config/os.toml`). To remove HQ, see [Uninstalling](#uninstalling).

## System requirements

The only hard requirement is **Node.js 24 LTS** (22.16+ also works). No Python,
no compilers, no database server, no Docker, no admin rights.

HQ stores everything in SQLite through Node's own built-in `node:sqlite`, which
is why the version matters more than it usually would: that module was added in
22.5 behind a flag, unflagged in 22.13 / 23.4, and only compiled **with FTS5**
from 22.16 on — the whole 23.x line lacks it. The installers don't do that
arithmetic; they run the thing HQ needs and, if your Node can't, fetch a private
Node 24 into the HQ folder. `npm run doctor` reports the same check any time.
(On a Node without FTS5 everything works; only the AI vault's keyword search
falls back to plain substring matching.)

Everything else scales with how much AI you want, and each tier is opt-in — you
are never charged disk or RAM for a feature you didn't turn on.

| | Lite (no AI) | + Local AI | + Voice |
| --- | --- | --- | --- |
| **Disk** | **~1.1 GB** | **~9.2 GB** | **~11 GB** |
| **RAM to run** | ~400 MB | 8 GB machine min, 16 GB comfortable | ~1.5 GB more, models resident |
| **CPU** | any 64-bit x64/arm64 | 4+ cores | 4+ cores (2 are pinned to speech) |
| **GPU** | not used | optional, speeds up replies | not used |
| **Network** | install only | install only | install only |

Measured on Windows 11 / Node 24, and roughly the same on macOS and Linux:

| What | Size | Notes |
| --- | --- | --- |
| HQ source | 5 MB | |
| `node_modules` | 1,040 MB | Next.js, React, MapLibre, Electron. No AI packages. |
| Production build (`.next`) | 54 MB | |
| Your database | 1–20 MB | one SQLite file; ~13 MB after a year of real use |
| **Lite total** | **~1.1 GB** | ↑ everything above — this is a complete HQ |
| Ollama runtime | 2.8 GB | full mode only |
| `granite4.1:8b` model | 5.3 GB | auto-picked at 12 GB+ RAM |
| `llama3.2:3b` model | 2.0 GB | auto-picked under 12 GB RAM |
| Claude Agent SDK | 250 MB | only if you attach Claude (`npm run os:ai`) |
| Voice models | 1.06 GB | Parakeet STT 633 MB, Kokoro TTS 330 MB, Piper 77 MB, wake word 20 MB |
| Voice npm packages | 765 MB | `kokoro-js`, `@huggingface/transformers`, `sherpa-onnx-node` + ONNX runtimes |

Notes worth knowing before you pick a tier:

- **RAM is the real constraint on the AI, not disk.** An 8B model wants ~8 GB
  free while it answers. `npm run os:model` reads your total RAM and picks
  `granite4.1:8b` at 12 GB+ or `llama3.2:3b` below — so it fits either way, but
  under 8 GB total the AI will feel slow and lite mode is the better trade.
- **Lite mode runs fine on 4 GB.** It's a Node server and a SQLite file.
- Hosted brains (Claude / OpenAI / Gemini) move the RAM cost off your machine
  entirely — with one attached, HQ's own footprint stays at the lite figures.
- HQ binds `127.0.0.1`, so nothing is reachable from other devices by default.

### Manual / developer setup

```bash
git clone https://github.com/AnotherHotSpot/Spidey-Tracker-HQ.git hq
cd hq
./setup.sh          # Windows: powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.sh` checks that your Node can run HQ, asks which brain you want, installs
dependencies, sets that brain up, then builds and opens the app. Or do it by
hand:

```bash
npm install
npm run os:model    # install Ollama + pull the local model (free, offline)
npm run app         # build the frontend + open the desktop window
```

Skip step two for a lite tree — `npm run os:lite` turns the AI off, and
`npm run os:model` turns it back on whenever you want it.

## Lite mode — HQ without the AI

Answer **1 — None** at the installer (or run `npm run os:lite` any time) and HQ
runs with no AI at all: **~8 GB less on disk, no Ollama on your machine, and not
one model download.**

What you keep: everything else. Today, Calendar, Classes, Tasks, Budget,
Progress, Goals, Habits, Insights, Résumé, Internships, Spidey Map, Music,
quick-add, notifications, the lock screen, export/import. None of it ever needed
a model, so none of it is degraded — the AI parts are simply not there.

What goes: the ◆ Spidey agent, voice, the nightly brain, AI-assisted résumé and
syllabus import (manual entry and the plain parsers still work), and the map's
AI analyst. The sidebar, the command palette and Settings hide those surfaces
rather than offering things that would only apologise.

Under the hood it is one switch — `[agent] enabled = false` in
`config/os.toml` — checked at the single point every model path goes through.
Nothing tries a provider, so nothing can accidentally reach one.

**It is fully reversible, and adding an AI later does not mean a big download.**
**Settings ▸ AI** in the app switches between Off, Claude and a local model, and
tells you what (if anything) is still missing. The same menu from a terminal:

```bash
npm run os:setup
```

Already have a brain (Ollama running, a Claude login, an API key)? Picking it
there is the whole job — nothing is fetched. Only the Ollama answer downloads a
model, and only when you don't already have one.

## The AI agent

HQ's agent (**Spidey**) sees your real HQ data through tools and can answer
questions and make changes on your behalf. Ask *"what's on my plate today?"* and
get a grounded answer from actual records; say *"add a dentist appointment
Thursday at 2"* and it proposes the change on a **confirmation card** — nothing
writes silently (per-tool auto-execution is opt-in). Reach it three ways: the
**◆ Spidey** full-screen (with an animated comic-panel stage), the **Cmd/Ctrl+K** command
palette, or hands-free **voice**.

### Choosing the brain

HQ ships pointed at a **free, fully-local** model, and lets you swap in a
hosted one whenever you want. All of this is one block in `config/os.toml`
(`[llm]` / `[llm.fallback]`) — no code changes.

The quickest way is **Settings ▸ AI** in the app, or `npm run os:setup` in the
HQ folder — both offer the same choices and write the config for you. The table
below is what they write, for anyone who would rather do it by hand.

| Brain | Cost | Setup |
| --- | --- | --- |
| **None (lite)** | Free | `npm run os:lite`. No agent, no downloads. See [Lite mode](#lite-mode--hq-without-the-ai). |
| **Ollama (default)** | Free, fully local | `npm run os:model` — installs Ollama and pulls a model sized to your RAM (`granite4.1:8b` on 12 GB+, `llama3.2:3b` under). Ships enabled; nothing else to do. Needs no npm packages. |
| **Claude** | Your Claude plan, or pay-as-you-go | `npm run os:ai` (fetches the 250 MB Agent SDK, which isn't installed by default), then install [Claude Code](https://claude.com/claude-code) and run `claude` once to log in — HQ picks it up automatically and it **takes priority**. Or set `[llm] prefer = "api"` and put `ANTHROPIC_API_KEY` in `.env`. |
| **OpenAI** | Pay-as-you-go | In `config/os.toml`: `[llm.fallback] provider = "openai"`, `mode = "force"`. Put `OPENAI_API_KEY` in `.env`. |
| **Gemini** | Pay-as-you-go | `[llm.fallback] provider = "gemini"`, `mode = "force"`. Put `GEMINI_API_KEY` in `.env`. |
| **Anything OpenAI-compatible** | Varies | `provider = "custom"` + `base_url` (LM Studio, llama.cpp, vLLM, …). |

With the default `mode = "auto"`, the local model runs every turn until a Claude
login appears, then Claude takes over — so adding or removing a brain is
seamless. `mode = "force"` pins HQ to the fallback provider you chose. Either
way, the same tools, confirmation gates, and usage ledger apply. Full details:
[`docs/SETUP.md`](docs/SETUP.md).

### Voice (optional)

Always-listening, **fully local** voice: wake word → speech-to-text → agent →
text-to-speech, all on your machine (raw mic audio is processed in memory and
never written to disk). One extra step fetches everything voice needs —
`npm run os:models` (note the plural) pulls the three speech packages and the
four models, ~1.8 GB in total, none of it installed until you ask. Then enable
`[voice]` in `config/os.toml` and click the mic orb.

### Day-to-day commands

```bash
npm run app          # build the frontend + open the native desktop window
npm run app:dev      # open without rebuilding (faster relaunch)
npm run dev          # dev server with live reload (http://localhost:8787)
npm test             # backend test suite
npm run doctor       # what this machine can run + what HQ installed where
npm run os:setup     # pick a brain (none / Claude / Ollama / another endpoint)
npm run os:model     # install/refresh the local Ollama model (also un-lites HQ)
npm run os:models    # fetch the voice packages + models
npm run os:ai        # fetch the Claude Agent SDK (only for the Claude lane)
npm run os:lite      # turn the AI off entirely
npm run os:lite-off  # turn it back on (no download — you already have a brain)
npm run seed         # load fictional sample data (no-op if data exists)
npm run reset        # wipe all data
```

## Features

| Area | What's there |
| --- | --- |
| **Today** | Command-center landing view: today's schedule, pending attendance (one-click *Went / Missed*), absence-email review queue, tasks due/overdue, budget bars, habits, weather, and world-news headlines. |
| **Calendar** | Month / week / day views merging classes, appointments, task deadlines, and birthdays. Click a slot to add an appointment; a live "now" line on week/day. |
| **Classes** | Full CRUD. A class's term + days-of-week auto-generates every meeting. Per-class attendance-email config (recipient, review/auto, grace window). Import a syllabus to seed the schedule. |
| **Tasks** | To-dos with due date, priority, optional class link, and repeat (daily/weekly/monthly). Overdue surfaces on Today and the calendar. |
| **Budget** | Manual income/expense entry, per-category monthly limits with progress bars, 80%/100% alerts, monthly summary, and CSV import with column mapping (parsed locally). |
| **Progress + Goals** | Goals with pace indicators and one-tap check-ins, projects with automatic STALE flags, daily-habit check-ins with streaks and a year heatmap, and a week-over-week **Momentum Index** — all auto-scored from what you actually do. |
| **Insights** | The audit trail behind the Momentum Index: a raw, filterable event feed of every attendance, expense, task, habit, and project event. |
| **Résumé** | A live, printable résumé builder — the printable sheet *is* the editor. Multiple templates, a design bar, and import that matches an uploaded doc's look. |
| **Internships** | A cybersecurity internship application board: track targets, roles, pay, application windows, and locations, and check them off as you apply. |
| **◆ Spidey Map** (`/osiris`) | A global OSINT console on a dark 3D map: live earthquakes, wildfires, flights, maritime traffic, satellites, cyber-attack feeds, markets, space weather, news — plus region packs of public CCTV / traffic cameras, and a **Contacts** address book that rides on the map. OSINT lookups (WHOIS, DNS, certs, CVEs) and an AI analyst on the same model lanes. **Nothing loads until you press GO LIVE** — until then the console makes zero network calls. Pick your own home view: fly the map anywhere and press **SET**. |
| **Music** | Optional Apple Music library player plus pinned Apple Music / Spotify embeds and a persistent mini-player across tabs. |
| **◆ Spidey** (`/jarvis`) | The agent on a comic-book stage: halftone panel, action lines that flare with its voice. Speak or type; it runs the same kernel, so it does everything HQ can. |
| **Lock screen** | An optional local passcode lock over the whole app (server-enforced), for when you step away. Off until you enroll one. |
| **Settings** | Your name, weather location/unit, email templates, data export/import (JSON), calendar `.ics` export, theme, the **AI on/off** switch, and every agent/voice knob the config file exposes. |

### Quick-add

One bar parses natural language: `dentist thursday 2pm`, `spent 14 on lunch`,
`cs class MWF 10-11`, `read chapter 3 due friday`. Unrecognized input is
captured as a task, so nothing is ever lost.

## Desktop app

HQ ships as a native **Electron** desktop app — its own window, no browser tab.
The shell runs the backend as a child process and reuses an already-running
server if you have one. HQ's server binds to `127.0.0.1`, so it is not reachable
from other devices; set `HQ_HOST=0.0.0.0` in `.env` if you want LAN/phone access
(read [Security & privacy](#security--privacy) first).

## Where your data lives

- **Database:** `data/hq.db` — one file holds everything (path via `HQ_DB` in `.env`).
- **Backups:** auto-snapshotted to `data/backups/` on launch; export/import JSON from **Settings → Data & backup**.
- **Calendar export:** download an **.ics** of classes, appointments, and open task deadlines.
- **Config:** `.env` (port, bind address, optional API keys) and `config/os.toml`
  (agent/voice/brain knobs) live in the project directory and are **gitignored**.

### Everything HQ puts on your machine

Run `npm run doctor` for this list with live sizes. There is nothing else — no
system files, no registry keys, no login items, no services, no daemons.

| What | Where | Size |
| --- | --- | --- |
| HQ, your data, dependencies, build | the HQ folder (`~/HQ` by default) | ~1.1 GB |
| Private Node.js (only if yours couldn't run HQ) | `<HQ>/.node` | ~50 MB |
| Voice models (only if you ran `npm run os:models`) | `<HQ>/data/os/models` | ~1.06 GB |
| Launcher | `~/Applications/HQ.app`, Desktop `HQ.lnk`, or `~/.local/share/applications/hq.desktop` | tiny |
| **Ollama + models** (only if you chose the local brain) | `~/.ollama` and Ollama's own install | ~8 GB |

### Uninstalling

```bash
cd ~/HQ && ./uninstall.sh     # Windows: cd $env:USERPROFILE\HQ ; .\uninstall.ps1
```

It prints the table above with real sizes and asks what to remove: just the
rebuildable bulk (`node_modules`, the build, the private Node), all of HQ but
**keep a copy of your data**, or all of it. Nothing is deleted until you have
seen the exact paths and typed `remove`. Add `--dry-run` (`-DryRun`) to look
without touching anything.

Ollama is never removed for you — other apps may use it — but the uninstaller
tells you where it is and the one command that removes it.

### Troubleshooting

**Start here:** `npm run doctor` in the HQ folder. It checks the runtime, prints
what is installed where, and reports which brain HQ can actually reach.

| Symptom | What it means |
| --- | --- |
| Build fails: `Failed to collect page data for /api/…` | Next.js evaluates every route while building, so a database-layer problem surfaces with an unrelated route's name. Look a few lines above it for the real error, and run `npm run doctor`. |
| `no such module: fts5` | Your Node was built without SQLite's FTS5 (all of 23.x, and 22.5–22.15). HQ 1.6+ degrades instead of failing; on an older copy, update HQ or install Node 24 LTS. |
| `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite` | Node is older than 22.13. Install Node 24 LTS from [nodejs.org](https://nodejs.org), or re-run the installer and let it fetch a private copy. |
| `database is locked` during a build | HQ is already running. `npm run build` uses a scratch database, so this means an older copy — update. |
| No ◆ Spidey, no voice, no Ask HQ | Lite mode is on. **Settings ▸ AI** turns it back on once a brain is available. |
| "HQ can't reach a model" | The brain isn't set up. **Settings ▸ AI** or `npm run os:setup` says which piece is missing and the one command that fetches it. |
| Ollama installed but HQ says it isn't answering | The Ollama server isn't running. Start it (`ollama serve`, or launch the app) and reload HQ. |

## Security & privacy

- The core app is fully local: no telemetry, no cloud, no accounts.
- **The AI runs locally by default.** With the shipped Ollama setup, agent and
  voice turns never leave your machine. They only reach a third party if *you*
  attach a hosted brain (Claude/OpenAI/Gemini) with your own key.
- **Every other external call is opt-in and visible:**
  - the **Today** header fetches world-news RSS headlines and (if you set a
    location) keyless Open-Meteo weather;
  - the **Music** page connects to Apple Music only if you set MusicKit up;
  - **Spidey Map / OSIRIS** is the big one: once you press **GO LIVE** it polls
    public OSINT sources (USGS, NOAA, NASA FIRMS, ADS-B, GDELT, crt.sh, NVD,
    public webcams, map tiles — ~40 hosts). Until that button is pressed the
    console makes **zero** requests, and closing the tab stops them.
- Raw microphone audio is processed in memory and never written to disk.
- HQ has no login (it's single-user and local), so it guards its own boundary:
  a built-in **Origin/Host check** blocks cross-site requests (CSRF),
  cross-origin WebSockets, and DNS-rebinding, and only HQ's own pages may call
  its API. **Update to v1.6.2 or later:** before v1.6.1 a web page you visited
  while HQ was running could run a program on your computer through the map's
  camera proxy; before v1.6.2 every device on your network could open HQ, and the
  lock screen left gaps (HQ's data could be fetched past it, the microphone stayed
  on behind it, and an open HQ window never locked by itself). Quit HQ and open it
  again after the update. To use it on your phone, set `HQ_HOST=0.0.0.0` in `.env`.
  Full analysis in
  [`docs/os/THREAT_MODEL.md`](docs/os/THREAT_MODEL.md).
- Agent safety: mutating tools require confirmation by default; dangerous
  capabilities (shell access, self-modification) are off by default and gated
  behind explicit arming; web content the agent fetches is treated as untrusted
  data.

## Project layout

```
hq/
  server.js              owns the HTTP listener; mounts Next, WS upgrade, voice, cron
  app/
    (app)/               one page.jsx per tab (Today, Calendar, Résumé, Spidey, …)
    api/                 every /api route (Next route handlers)
  components/
    pages/               the big per-tab components
    os/                  HQ/OS UI (voice orb, protocol bar, agent pages, lock)
    jarvis/              the animated face + voice hook
    osiris/              the Spidey Map / OSINT console + contacts
  backend/
    db.js                node:sqlite schema, migrations, settings helpers
    seed.js              fictional sample data
    os/                  the agent layer (llm lanes, tools, voice, vault, brain)
  scripts/
    ai-setup.mjs         `npm run os:setup` — the brain picker every installer uses
    ollama-setup.mjs     `npm run os:model` — the free local brain
    ai-deps.mjs          the on-demand AI packages (`os:ai`, `os:models`)
    lite-mode.mjs        `npm run os:lite` — the AI master switch
    doctor.mjs           `npm run doctor` — runtime + install report
  uninstall.sh/.ps1      the inventory, and the remover
  config/os.toml.example the reference config (copy to config/os.toml)
  docs/                  SETUP, and os/{ARCHITECTURE,RUNBOOK,THREAT_MODEL}
```

More: [`docs/SETUP.md`](docs/SETUP.md) ·
[`docs/os/ARCHITECTURE.md`](docs/os/ARCHITECTURE.md) ·
[`docs/os/RUNBOOK.md`](docs/os/RUNBOOK.md) ·
[`docs/os/THREAT_MODEL.md`](docs/os/THREAT_MODEL.md).

## License

[MIT](LICENSE). The visual theme is an original pixel/retro HUD aesthetic; any
3D face/character model you supply is your own and is not bundled (model files
are gitignored). Honor the license of anything you add.
