# HQ — Local-first Life Manager 🕸️

A **local-first, single-user** life dashboard that unifies your class schedule,
calendar, budget, tasks, habits, résumé, job hunt, and class-attendance
tracking — with an **optional AI voice agent that runs on a free local model**.
Everything lives on your machine in one SQLite file. **No cloud backend, no
accounts, no telemetry.**

The AI (**Spidey**) works out of the box on a local model via
[Ollama](https://ollama.com) — nothing leaves your machine, no API key, no
bill. Prefer Claude, OpenAI, or Gemini? Attach any of them in one step
(see [Choosing the brain](#choosing-the-brain)).

## Install — one line, that's it

Nothing to pre-install: no Git, no Node.js, no questions to answer.

**macOS / Linux** — paste into a terminal:
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.sh)"
```

**Windows** — paste into PowerShell (right-click Start → "Terminal"):
```powershell
irm https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.ps1 | iex
```

The installer:

1. downloads HQ into a single folder (`~/HQ`, or `%USERPROFILE%\HQ` on Windows);
2. brings along a private copy of Node.js if your machine doesn't have a
   new-enough one (no admin rights — it lives inside the HQ folder and touches
   nothing else);
3. installs dependencies and builds the app;
4. **sets up the free local AI**: installs [Ollama](https://ollama.com) if
   needed, starts it, and downloads the model sized to your RAM;
5. makes a double-clickable launcher (an **HQ** app in `~/Applications` on
   macOS, an **HQ** shortcut on your Desktop on Windows, an app-menu entry on
   Linux) and opens HQ.

Re-running the same line later **updates** HQ in place — your data and settings
are never touched (they live in gitignored files: `data/hq.db`, `.env`,
`config/os.toml`). To uninstall, delete the HQ folder and the launcher; nothing
else on the machine was changed.

### Manual / developer setup

The only hard requirement is **Node.js 22.5+** (24 LTS recommended — HQ uses the
built-in `node:sqlite`; no Python, no C/C++ build tools, no database server):

```bash
git clone https://github.com/AnotherHotSpot/Agentic-OSHQ.git hq
cd hq
./setup.sh          # Windows: powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.sh` checks Node, installs dependencies, sets up the local AI model, then
builds and opens the app. Or do it by hand:

```bash
npm install
npm run os:model    # install Ollama + pull the local model (free, offline)
npm run app         # build the frontend + open the desktop window
```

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

| Brain | Cost | Setup |
| --- | --- | --- |
| **Ollama (default)** | Free, fully local | `npm run os:model` — installs Ollama and pulls a model sized to your RAM (`granite4.1:8b` on 12 GB+, `llama3.2:3b` under). Ships enabled; nothing else to do. |
| **Claude** | Your Claude plan, or pay-as-you-go | Install [Claude Code](https://claude.com/claude-code) and run `claude` once to log in — HQ picks it up automatically and it **takes priority**. Or set `[llm] prefer = "api"` and put `ANTHROPIC_API_KEY` in `.env`. |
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
never written to disk). One extra download of the local speech models:
`npm run os:models` (note the plural). Then enable `[voice]` in `config/os.toml`
and click the mic orb.

### Day-to-day commands

```bash
npm run app          # build the frontend + open the native desktop window
npm run app:dev      # open without rebuilding (faster relaunch)
npm run dev          # dev server with live reload (http://localhost:8787)
npm test             # backend test suite
npm run os:model     # install/refresh the local Ollama model
npm run os:models    # download the local voice models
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
| **Scanner** | Live police / fire / EMS radio in-app: add your local Broadcastify feeds by ID (ships with none — you choose), with pointers to the Broadcastify directory and OpenMHz for P25 systems. Streams only while you listen. |
| **Music** | Optional Apple Music library player plus pinned Apple Music / Spotify embeds and a persistent mini-player across tabs. |
| **◆ Spidey** (`/jarvis`) | The agent on a comic-book stage: halftone panel, action lines that flare with its voice. Speak or type; it runs the same kernel, so it does everything HQ can. |
| **Lock screen** | An optional local passcode lock over the whole app (server-enforced), for when you step away. Off until you enroll one. |
| **Settings** | Your name, weather location/unit, email templates, data export/import (JSON), calendar `.ics` export, theme, and every agent/voice knob the config file exposes. |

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

## Security & privacy

- The core app is fully local: no telemetry, no cloud, no accounts.
- **The AI runs locally by default.** With the shipped Ollama setup, agent and
  voice turns never leave your machine. They only reach a third party if *you*
  attach a hosted brain (Claude/OpenAI/Gemini) with your own key.
- **Every other external call is opt-in and visible:**
  - the **Today** header fetches world-news RSS headlines and (if you set a
    location) keyless Open-Meteo weather;
  - the **Scanner** streams Broadcastify audio only while you're listening;
  - the **Music** page connects to Apple Music only if you set MusicKit up;
  - **Spidey Map / OSIRIS** is the big one: once you press **GO LIVE** it polls
    public OSINT sources (USGS, NOAA, NASA FIRMS, ADS-B, GDELT, crt.sh, NVD,
    public webcams, map tiles — ~40 hosts). Until that button is pressed the
    console makes **zero** requests, and closing the tab stops them.
- Raw microphone audio is processed in memory and never written to disk.
- HQ has no login (it's single-user and local), so it guards its own boundary:
  a built-in **Origin/Host check** blocks cross-site requests (CSRF),
  cross-origin WebSockets, and DNS-rebinding. Full analysis in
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
    ollama-setup.mjs     `npm run os:model` — the free local brain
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
