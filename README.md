# HQ — Local-first Life Manager 🔥

A **local-first, single-user** life dashboard that unifies your class schedule,
appointments, calendar, budget, tasks, habits, people, maps, and class-attendance
tracking — with an optional Claude-powered voice agent (**Jarvis**) on top.
Everything lives on your machine in one SQLite file. **No cloud backend, no
accounts, no telemetry.**

Dark **ember** theme with animated embers. Ships as a native desktop app.

## Install — one line, that's it

Nothing to pre-install: no Git, no Node.js, no questions to answer.

**macOS** — paste into Terminal (⌘-Space, type "Terminal"):
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.sh)"
```

**Windows** — paste into PowerShell (right-click Start → "Terminal"):
```powershell
irm https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.ps1 | iex
```

The installer downloads HQ into a single folder (`~/HQ` on macOS/Linux,
`%USERPROFILE%\HQ` on Windows), brings along a private copy of Node.js if your
machine doesn't have one, builds the app, and opens it. From then on HQ is just
an app you double-click: **HQ** in ~/Applications on macOS (⌘-Space and type
HQ), the **HQ** shortcut on your Desktop on Windows, an app-menu entry on
Linux.

No Claude subscription? The installer notices (no Claude Code login on the
machine) and sets up a **free local brain** for Jarvis automatically — Ollama
plus a model sized to your computer's memory, all running on your own hardware.
The in-app wizard can also do this later, and a Claude login always takes over
seamlessly if you add one.

Re-running the same line later **updates** HQ in place — your data, settings,
and first-run setup are never touched (they live in gitignored files:
`data/hq.db`, `.env`, `config/os.toml`). Same for `git pull` on a clone. You
will never be walked through setup twice. To uninstall, delete the HQ folder
and the launcher; nothing else on the machine was changed.

On first launch HQ shows a **setup wizard** right in the window:

1. **Your name** — used in greetings and email templates.
2. **Weather location** — a city for the Today-header weather widget, or leave
   blank to use browser geolocation.
3. **Sample data** — optionally load a term of fictional classes/tasks/habits
   so the dashboard isn't empty while you explore.
4. **Jarvis (optional)** — enable the AI agent with your Claude subscription
   (via a Claude Code login) or an Anthropic API key — or skip it and HQ stays
   fully offline.
5. **Jarvis's face (optional)** — upload your own 3D head model
   (`.glb`/`.gltf`/`.obj`) for the holographic face, or keep the built-in
   sculpt.
6. **Voice (optional)** — one-time ~600 MB download of fully local speech
   models (wake word, STT, TTS). Skip for text-only chat.

Every step is skippable and everything can be changed later in Settings.

### Manual / developer setup

If you'd rather clone it yourself, the only requirement is **Node.js 22.5+**
(24 LTS recommended — HQ uses the built-in `node:sqlite`; no Python, no C/C++
build tools, no database server):

```bash
git clone https://github.com/AnotherHotSpot/Agentic-OSHQ.git hq
cd hq
./install.sh      # Windows: powershell -ExecutionPolicy Bypass -File setup.ps1
```

Run from a clone, `install.sh` installs that checkout in place — same result as
the one-liner, including the double-clickable HQ app. `./setup.sh` is the
minimal terminal-only route (no launcher), and plain `npm install && npm run app`
works too — the wizard still greets you on first launch.

### Day-to-day commands

```bash
npm run app          # build the frontend + open the native desktop window
npm run app:dev      # open without rebuilding (faster relaunch)
npm run shortcut     # create an "HQ" Desktop shortcut with the ember icon
npm run dev          # development server with live reload (localhost:8787)
npm test             # backend test suite
npm run seed         # load sample data (no-op if data exists)
npm run reset        # wipe all data
npm run os:models    # download the voice models (the wizard can also do this)
```

## Features

| Area | What's there |
| --- | --- |
| **Today** | Command-center landing view: today's schedule, pending attendance (one-click *Went / Missed*), absence-email review queue, tasks due/overdue, budget bars, habits, weather, world-news headlines. |
| **Calendar** | Month / week / day views merging classes, appointments, task deadlines, and **birthdays** (from People). Click a day/slot to add an appointment; a live "now" line on week/day. |
| **Classes** | Full CRUD. A class's term + days-of-week auto-generates every meeting. Per-class attendance-email config (recipient, review/auto, grace window). |
| **People** | Personal relationship tracker: contacts (how you met, birthday, tags, personality/relationship traits), person-to-person **connections**, and a per-person **conversation log**. Group filters, a Bio tab plus a tab per group, and an **editable relationship graph** you can drag to arrange and save. |
| **Groups** | Organize people by context (Work, Gym, College, Family…), each with a color. A person can be in many groups, each with its own info tab. |
| **Attendance + email** | Mark meetings attended/missed. A miss drafts a templated absence email; **Send** opens it in your own mail app (mailto), and it's logged. Editable templates with `{class_name}`/`{date}`/`{my_name}` placeholders. |
| **Budget** | Manual income/expense entry, per-category monthly limits with progress bars, 80%/100% alerts, monthly summary, and **CSV import** with column mapping (parsed locally). |
| **Tasks** | To-dos with due date, priority, optional class link, and **repeat** (daily/weekly/monthly). Overdue surfaces on Today and the calendar. |
| **Reminders** | Configurable lead-time notifications for appointments and task deadlines (desktop + in-app bell). |
| **Habits** | Daily check-ins with streak counts, a 7-day dot grid, and a **GitHub-style year heatmap** (click any cell to backfill). |
| **Weekly Review** | Attendance rate, spend vs. budget, tasks completed, habits held — last 7 days. |
| **Insights** | **Auto-logged** productivity tracking — completing tasks, attending classes, logging spending, checking habits, and shipping projects all score themselves. A pace-compared week-over-week Momentum Index, goals with pace indicators and one-tap check-ins, projects with automatic STALE flags, and a raw event feed as the audit trail. |
| **Map** | An editable dark map of *your* world — opens on a top-down view of the US; pin your places with drag-and-drop icons (food 🍕, hotspot 🔥, crime 🚨, home 🏠…), drop any contact's home onto it from the **People bar**, trace streets in your own color code (with optional **🛣 Lock to roads** snapping), or shade whole areas. Everything saves locally and rides in backups. |
| **Scanner** | Live police / fire / EMS radio in-app: add your local Broadcastify feeds by ID (one at a time, volume control, live indicator), with pointers to the Broadcastify directory and OpenMHz for P25 police systems. Streams only while you listen. |
| **◆ OSIRIS** (`/osiris`) | A full **global OSINT console** on a dark 3D globe: live earthquakes, wildfires, flights, maritime traffic, satellites, conflict frontlines, cyber-attack and malware feeds, markets, space weather, news — plus **36 region packs of public CCTV / traffic cameras** (US states, NYC, Chicago, Europe, Asia, more) viewable in-app. OSINT lookups (WHOIS, DNS, certs, sanctions, CVEs, breach data) and an AI analyst riding the same Jarvis model lanes. **Nothing loads until you press GO LIVE** — until then the console makes zero network calls. Pick your own HOME: fly the map anywhere and press **SET**. |
| **Music** | Full **Apple Music** player (optional MusicKit setup): your library in a searchable list plus a persistent mini-player across every tab. Also keeps pinned Apple Music / Spotify embed players. |
| **HQ/OS Shell** | **Cmd/Ctrl+K** command palette with an **Ask HQ** agent mode, the persistent voice orb, a morning-brief card, and a raw filterable `/os/events` debugger. |
| **◆ Jarvis** (`/jarvis`) | The agent with a face: a holographic head that glows and animates as it speaks (audio-reactive). Speak or type; it runs the same kernel, so it does everything HQ/OS can. |
| **HQ/OS Agent** (`/os`) | AI agent over your own data: ask "what's on my plate today" and get a grounded answer from real HQ records via tools. Mutations show a **confirmation card** — nothing writes silently (per-tool auto-execution is opt-in). Runs on your Claude subscription (Claude Code login), an Anthropic API key, **or — with no subscription at all — a free local model via [Ollama](https://ollama.com)**: install Ollama, `ollama pull granite4.1:8b`, and Jarvis works fully offline. A Claude login, when present, always takes priority. See [`docs/os/RUNBOOK.md`](docs/os/RUNBOOK.md). |
| **HQ/OS Voice** | Always-listening voice assistant, fully local: wake word → VAD → Whisper STT → agent → local TTS. Click the orb to arm the mic; mutations are read back for a spoken yes/no (silence cancels, never confirms); say the wake word to interrupt mid-sentence. Raw audio never touches disk. |
| **HQ/OS Brain** (`/os/brain`) | A self-updating memory that learns how you use HQ: nightly distillation into durable facts and falsifiable patterns, each traced to its source events, with a review queue you approve or reject. A drift guard blocks anything about health, mental state, or third parties. |
| **Obsidian bridge** | Point `[vault] path` in `config/os.toml` at your vault: HQ indexes notes with local hybrid search (nothing leaves the machine) and writes — only inside the vault's `HQ/` folder, never deleting, always diffing first — quick captures and a wikilinked daily brief. |
| **HQ/OS Usage** (`/os/usage`) | Every model call lands in a local ledger: spend over time, purpose split, cache hit rate, latency. Soft daily caps downgrade background jobs; a hard monthly cap pauses the agent. |
| **Quick-add** | One bar parses natural language: `dentist thursday 2pm`, `spent 14 on lunch`, `cs class MWF 10-11`, `read chapter 3 due friday`. Also searches existing records as you type. |

### Quick-add syntax

- **Expense** — starts with `spent`: `spent 14 on lunch` → expense, category guessed.
- **Class** — day codes + time range: `cs class MWF 10-11` (M T W R=Thu F S U=Sun).
- **Task** — starts with `task`, contains `due`, or a repeat clause: `read chapter 3 due friday`, `water plants every week`.
- **Appointment** — anything else: `dentist thursday 2pm`.

Unrecognized input is captured as a task, so nothing is ever lost.

## Desktop app

HQ ships as a native **Electron** desktop app — its own window, no browser tab,
an ember taskbar icon. The shell runs the backend as a child process using your
system Node and reuses an already-running server if you have one.

After `npm run shortcut`, double-click **"HQ"** on your Desktop — it boots the
server silently and opens the app; closing the window shuts the server down.

> The desktop window is the default front end. HQ's server binds to
> `127.0.0.1`, so it is not reachable from other devices — set
> `HQ_HOST=0.0.0.0` in `.env` if you want LAN/phone access (see
> [Security & privacy](#security--privacy)).

## Where your data lives

- **Database:** `data/hq.db` — one file holds everything (path via `HQ_DB` in `.env`).
- **Backups:** auto-snapshotted to `data/backups/` on launch; export/import JSON from **Settings → Data & backup**.
- **Calendar export:** download an **.ics** of classes, appointments, and open task deadlines — importable into any calendar app.
- **Config:** `.env` (port, bind address, optional API key) and `config/os.toml`
  (agent/voice knobs) live in the project directory and are **gitignored**. The
  setup wizard writes them for you.

## Security & privacy

- The core app is fully local: no telemetry, no cloud, no accounts.
- **Every external call is opt-in and visible:**
  - the **Today** header fetches world-news RSS headlines and (if you set a
    location) keyless Open-Meteo weather;
  - the **Map** page loads street tiles (CARTO/OpenStreetMap) while open, and
    calls OSRM only when you use "Lock to roads";
  - the **Scanner** page streams Broadcastify audio only while you're listening;
  - the **Music** page connects to Apple Music only if you set MusicKit up;
  - **OSIRIS** is the big one: once you press **GO LIVE** it polls public
    OSINT sources (USGS, NOAA, NASA FIRMS, ADS-B, GDELT, crt.sh, NVD, public
    webcams, CARTO tiles — ~40 hosts). Until that button is pressed the
    console makes **zero** requests, and closing the tab stops them;
  - **Jarvis** talks to Anthropic's Claude only if you enable it. Without a
    Claude login it can instead use a **local Ollama** (127.0.0.1 — not an
    external call), or a cloud key (OpenAI/Gemini) only if you configure one
    in `[llm.fallback]`.
- Everything else (schedule, people, finances, notes, pins, voice audio) stays
  on your disk. Raw mic audio is processed in memory and never written.
- HQ has no login (it's single-user and local), so it guards its own boundary:
  a built-in **Origin/Host check** blocks cross-site requests (CSRF),
  cross-origin WebSockets, and DNS-rebinding from web pages you happen to
  visit. Full analysis in [`docs/os/THREAT_MODEL.md`](docs/os/THREAT_MODEL.md).
- Agent safety: mutating tools require confirmation by default, dangerous
  capabilities (shell access, self-modification) are off by default and gated
  behind explicit arming, and web content the agent fetches is treated as
  untrusted data.

## Project layout

```
hq/
  server.js              owns the HTTP listener; mounts Next, WS upgrade, voice,
                         cron, vault watcher
  app/
    (app)/               one page.jsx per tab (Today, Calendar, Map, Jarvis, …)
    api/                 every /api route (Next route handlers)
    setup/               the first-run setup wizard
  components/
    pages/               the big per-tab components
    os/                  HQ/OS UI (orb, protocol bar, agent pages)
    jarvis/              the holographic face + voice hook
    ui/                  shadcn/ui primitives (ember-styled)
  backend/
    db.js                node:sqlite schema, migrations, settings helpers
    seed.js              fictional sample data
    lib/                 dates, occurrences, attendance, notify, scheduler,
                         backup, quickadd, news, weather, productivity, resume…
    os/                  the agent layer: kernel, tools, voice, vault, brain,
                         protocols (see docs/os/)
  electron/              native window shell + icon/shortcut generators
  data/                  your data (gitignored — never leaves your machine)
```

More docs: [`docs/SETUP.md`](docs/SETUP.md) ·
[`docs/os/ARCHITECTURE.md`](docs/os/ARCHITECTURE.md) ·
[`docs/os/RUNBOOK.md`](docs/os/RUNBOOK.md) ·
[`docs/os/THREAT_MODEL.md`](docs/os/THREAT_MODEL.md)

## License

MIT — see [LICENSE](LICENSE).
