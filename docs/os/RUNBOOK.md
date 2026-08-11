# HQ/OS Runbook

> Covers all six phases: **1 Kernel**, **2 Usage & Cost Ledger**, **3 Voice**,
> **4 Obsidian Bridge**, **5 Self-Updating Brain**, **6 the Shell**.
> See also `ARCHITECTURE.md` and `THREAT_MODEL.md`.

## Setup

1. **Auth — no API key needed.** The agent runs on your **Claude (Max plan)
   subscription** through the Claude Code login: run `claude` in a terminal
   once and sign in — HQ/OS rides that login via the Claude Agent SDK.
   `api.anthropic.com` is the only external host HQ/OS ever contacts.
   - Prefer pay-as-you-go instead? Set `[llm] prefer = "api"` in
     `config/os.toml` and put `ANTHROPIC_API_KEY=sk-ant-...` in `hq/.env`.
   - Under the default `prefer = "subscription"`, any `ANTHROPIC_API_KEY` is
     scrubbed from the agent process so nothing bills the API by accident.
2. **Config** — `config/os.toml` (gitignored, per-machine). Reference with
   every knob commented: `config/os.toml.example`. Missing file = defaults.
   Model rates for the ledger: `config/pricing.toml`.
3. Run HQ as usual: `npm start` (or `npm run dev`), open **OS → Agent** (`/os`).

## What Phase 1 shipped

| Piece | Where |
|---|---|
| Append-only event bus `os_events` (UPDATE/DELETE blocked by triggers) | `backend/migrations/001_os_events.sql`, `backend/os/events.js` |
| Migration runner (`backend/migrations/*.sql`, tracked in `os_migrations`) | `backend/os/db.js` |
| Emit hooks: activity + notification funnels, ~15 route mutation sites | `lib/activity.js`, `lib/notify.js`, `routes/*.js` |
| Agent kernel: sessions, checkpoint queue, confirmation gate | `backend/os/agent/kernel.js` |
| Tools v1 (read/mutate classified, strict schemas) | `backend/os/agent/tools.js` |
| Session context builder (~2k-token cap, cached stable prefix) | `backend/os/agent/context.js` |
| WebSocket stream (tokens + kernel state) | `backend/os/ws.js` → `/api/os/ws` |
| API: `/api/os/health`, `/agent/chat`, `/agent/confirm`, `/events` | `backend/routes/os.js` |
| `/os` page: chat, confirmation cards, kernel state, events tail | `frontend/src/os/OsPage.jsx` |

## What Phase 2 shipped

| Piece | Where |
|---|---|
| The sole Claude path: Agent SDK transport + per-call ledger write | `backend/os/llm/client.js` |
| `os_llm_calls` ledger + `os_usage_reports` | `backend/migrations/002_os_llm_ledger.sql` |
| Cost model (api-equivalent $, editable without code changes) | `config/pricing.toml` |
| Budget guardrails: soft daily cap (background-model downgrade + notification), hard monthly cap (agent paused unless override) | `backend/os/llm/budget.js` |
| Usage dashboard: spend/day, purpose split, cache hit rate, p50/p95 latency, top conversations, override toggle | `frontend/src/os/OsUsage.jsx` → `/os/usage` |
| Usage API | `GET /api/os/usage/summary`, `POST /api/os/usage/override` |
| Nightly org reconciliation (only when `ANTHROPIC_ADMIN_KEY` is set; silent skip otherwise) | `backend/os/jobs.js` |

**Billing semantics:** under `prefer = "subscription"` the ledger's
`estimated_cost_usd` is the **modeled** api-equivalent cost (each row's
`billing` column says which mode produced it). It doesn't hit a card — it
meters how hard HQ leans on the Max plan, and the caps act on it identically.

## How the agent runs a turn

`POST /api/os/agent/chat` → kernel builds the session context (stable prefix
cached across turns via the SDK's system-prompt boundary) → the Agent SDK runs
the tool loop with **only** HQ's 12 MCP tools (every Claude Code built-in —
Bash, file access, web — is disabled) → each tool call passes through the
kernel's permission gate:

- `read` tools and `[agent.auto]`-listed tools execute immediately;
- other `mutate` tools **pause inside the gate** — the UI shows a card, and
  `POST /agent/confirm` approves (executes) or declines (the model is told the
  user declined). A 15-minute silence counts as declined, never approved.

Every run writes exactly one `os_llm_calls` row. Grep-proof of the single
code path: `@anthropic-ai/claude-agent-sdk` is imported by
`backend/os/llm/client.js` and nowhere else.

## Inspecting what the model saw / spent

- Assembled system prompts: `data/os/context.log` (stable + volatile parts).
- Actions and decisions: `os_events` (page tail or `GET /api/os/events`).
- Tokens, cache hits, latency, modeled cost: `/os/usage` or
  `GET /api/os/usage/summary?days=30`.

## Voice (Phase 3) — say "Spidey"

**Wake word:** say **"hey Spidey, …"** or just **"Spidey, …"** (hands-free,
always listening; he ignores everything until he hears his name). It's
`[voice] wake_word` in `config/os.toml` (default `"hey spidey"`), encoded to
KWS BPE automatically — change it to any word/phrase you like.

With a two-word phrase the bare name works too, but only for names on the
`BARE_WAKE_FORMS` allowlist in `backend/os/voice/sentences.js`. Pick a name
that isn't a sound inside ordinary English, and **measure any change** with
`npm run os:wake-gauntlet` — a short or common-sounding name false-wakes on
ambient speech and TV audio.

Any conversational opener before the name works as well — *"what's up
Spidey"*, *"good morning Spidey"*, *"yo Spidey"*, *"excuse me Spidey"* — via
the `WAKE_OPENERS` allowlist in the same file. It's an adversarially vetted
list, and the exclusions carry the safety: *"It's Spidey!"*, *"There's
Spidey!"*, *"Now Spidey will read the news"* are third-person narration and
never wake him, because words like it/there/now/yeah/no/well/look/listen are
deliberately not openers.

**Hands-free (no clicking):** on by default. The mic **auto-arms on every
load** so you never click the orb — Spidey is listening for his name from the
moment HQ opens. Toggle it in **Settings ▸ Voice** ("Hands-free — always
listen"). In the Electron desktop app it's fully seamless (mic auto-granted,
`autoplayPolicy: no-user-gesture-required` so his spoken replies play without a
click). In a plain browser the FIRST load may ask for mic permission once (or
need one click if the browser blocks gesture-less capture); after that grant it
auto-arms forever. Clicking the floating head mutes it until you click again or
reload. Preference: `localStorage hq_voice_handsfree` (`0` = off).

> **Wake tuning.** A short name is near the floor of the small (3.3M) KWS
> model, so the spotter is deliberately sensitive: `kws_threshold = 0.05`.
> That costs nothing in false wakes because a spotter hit no longer wakes him
> by itself — `wake_verify` transcribes the pre-roll and the wake only counts
> if the text agrees. Extra hits die there and are logged as
> `voice.wake_rejected`. Lower the threshold if he is **too deaf**; raise it if
> he becomes hard to interrupt mid-sentence.
>
> Its verdict is **frame-phase dependent**, so a single-shot spotter test
> lies — always use `npm run os:wake-gauntlet`, which sweeps clips across both
> voices and reports false wakes and misses together.

**Setup once:** `npm run os:models` (downloads the four local models, ~900MB,
into `data/os/models/` — wake word, VAD, Parakeet Unified EN 0.6B, TTS voice).
Set `[voice] enabled = true` in `config/os.toml`, restart HQ, then click the
**orb** (bottom-right, any page) and grant the mic. The orb ring means the mic
is hot; click again = kill switch (tracks stopped, socket closed, nothing
listens). `enabled = false` loads no models and registers no route at all.

**Pipeline (all local, in a worker thread):** browser mic → 16k PCM over
`/api/os/voice` → wake word (zipformer KWS, phrase configurable — encoded to
BPE automatically) → Silero VAD (700ms endpoint, 30s ceiling) → NVIDIA
Parakeet Unified EN 0.6B (int8 NeMo transducer, non-streaming — replaced
whisper base.en in v0.87.0 for accuracy) → agent kernel → sentence-streamed
TTS back to the browser.
The only network call in a voice turn is the kernel's Claude call.

**Persona:** `[voice] persona = "spidey"` shapes spoken replies (composed
dry-wit AI); `"none"` gives plain ones. The default voice is Kokoro's
**`af_heart`** (`[voice] kokoro_voice`) at `kokoro_dtype = "fp32"`. Swap
voices by editing the config knob — the full list is at
[hf.co/hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M); a new
voice caches on first synthesis, so run any TTS once while online after
changing it.

> Don't assume a smaller dtype is faster. On the reference machine `q8` and
> `q4f16` both benchmarked **slower** than `fp32`; measure before "optimizing".

**Confirmations by voice:** mutate tools are read back — *"Log $25.00 expense
· Textbooks — confirm?"* — and execute only on "yes/confirm/do it". "No/
cancel" declines; **silence times out to cancel, never to confirm**; saying
the wake word abandons the pending action.

**Barge-in:** say the wake word while HQ talks — playback cuts instantly
(~36ms measured). `vad_barge_in = true` also cuts on any speech, but needs
good echo cancellation.

**Conversation mode** (`[voice] conversation_mode`, off by default; toggle live
in Spidey Settings) shapes a warmer, conversational reply style — he may close
with "Anything else, sir?" when it fits, and answers a bare closing phrase
("that's all", "thanks", "goodbye", …) with a graceful sign-off. It does **not**
hold the mic open: after every reply the live-conversation mic closes and HQ
returns to fully silent wake-word idle, so each request starts by saying his name
again. Only the **All Ears** protocol keeps the mic open continuously, until you
deactivate it — the on-device wake word is all that stays active otherwise.

**Privacy:** raw audio is never written to disk; only transcripts persist
(`os_events` kind `voice.transcript`). Headless proof of the whole pipeline:
`npm run os:voice-test` (TTS speaks the wake phrase into the mic path).

**Known quirks:** the STT can clip the first word right after the wake word —
a tiny pause after the name helps. (Much rarer since the v0.87.0 Parakeet
upgrade; the old whisper base.en did this constantly.)

## System access — Spidey reaching your machine

**Off by default.** Turn it on in `config/os.toml` under `[agent.system]`:

```toml
[agent.system]
enabled     = true    # master switch — files, apps (read + list always; more below)
allow_write = true    # create / overwrite (keeps a .hqbak) / move files
allow_exec  = false   # open apps + run_command (arbitrary shell) — the big one
root_dirs   = []      # file tools confined here; empty = your home folder
```

Restart HQ. The boot line prints the posture (`system ON (write ON, exec off)`)
so you always know what's armed; enabling `exec` prints an extra warning.

**Or flip them from the UI — Spidey Settings.** The `/os/fetchers` tab
("Spidey Settings" in the sidebar, OS group) shows every capability as a live
switch: web/research, the Scout sandbox, and system access (read / write / exec).
Changes save to `config/os.toml` (comments preserved) and take effect on Spidey's
**next turn** — no restart, because the gates read config fresh each turn. Arming
**command exec** requires an explicit in-UI confirm (the API refuses to arm it
without `confirm:true`, returning 428), and every change is recorded as a
`config.changed` event in `/os/events`. The knobs are an allow-list — only the
listed keys are editable this way; nothing else in the config is reachable from
the browser. Voice enable/disable and the vault path still need a config edit +
restart (they load models/watchers at boot).

The same tab also has Spidey's **persona sliders** — `wit` (dry humor /
personality) and `depth` (how thorough) — and a **continuous conversation**
toggle. All persist to `os.toml` and take effect next turn.

**What he can do:** `list_dir`, `read_file`, `system_info` (reads, no prompt);
`write_file`, `move_file` (need `allow_write`, always confirm); `open_app`,
`run_command` (need `allow_exec`, always confirm). **No delete** — he moves
things aside, never destroys.

**The safety model (see THREAT_MODEL Threat 6 for the full accounting):**
- Every write/exec shows a confirmation card first; reads are path-confined.
- Paths can't escape `root_dirs` (symlink escapes rejected); scope it tighter
  than home if you want (`root_dirs = ["C:/Users/you/HQ-workspace"]`).
- **The taint wall:** if a conversation ingests raw web content it loses system
  access for the rest of that conversation. Normal web *research* goes through
  the isolated **Scout** and does NOT taint — so research + file work coexist.
- **The Scout runs OS-sandboxed** (`[agent.scout] os_sandbox`, on by default).
  The web-facing child that parses raw pages is launched under Node's Permission
  Model, so it can read only its own code + the Claude login, write only temp,
  and cannot spawn processes — a hijacked Scout can't read `hq.db`/the vault or
  drop a payload. The boot posture line shows `web on (scout sandbox ON)`. This
  is runtime-enforced, not a kernel sandbox — see THREAT_MODEL Threat 6 for the
  honest limit (a native engine exploit would bypass it; AppContainer/VM is the
  stronger unbuilt tier). Turn it off only if a Node/SDK change needs a wider
  grant and the Scout stops working:

  ```toml
  [agent.scout]
  os_sandbox = false   # escape hatch — disables the --permission confinement
  ```
- Everything is audited: `GET /api/os/events?source=system` (or `/os/events`).

**Kill switch:** flip `enabled = false` (or just `allow_exec = false`) and
restart — the tools disappear from the model entirely.

**Scoping advice:** start with `allow_exec = false`. Reading/writing files
covers most "assistant" needs; only enable command execution when you
understand it's genuine arbitrary code execution on your box (gated by
confirmation + a clean session, but real).

## Obsidian bridge (Phase 4)

**Setup:** point `[vault] path` in `config/os.toml` at your Obsidian vault root
(e.g. `C:/Users/you/Documents/My Vault`). Restart HQ. Empty path = bridge fully
off (no watcher, no indexing, tools say "not configured").

**Read path:** on boot HQ indexes every `.md` (skipping `.obsidian`/`.git`/dot
dirs) — frontmatter, `[[wikilinks]]`, `#tags`, and heading-chunked bodies into
`os_vault_notes/links/chunks` + FTS5, with local 384-dim embeddings
(all-MiniLM-L6-v2, ONNX/CPU, cached in `data/os/models/hf`) into a `sqlite-vec`
table. A chokidar watcher reindexes edits within ~5s (debounced 2s for save
churn); re-embeds only chunks whose hash changed. If `sqlite-vec` can't load on
a machine, search silently degrades to FTS-only.

**Search:** `search_vault` = hybrid retrieval — FTS5 keyword + vector KNN fused
by reciprocal-rank fusion — and returns each hit's **one-hop neighborhood**
(inbound + outbound resolved links) so the agent sees a note's graph context,
not just the note. `GET /api/os/vault/search?q=…` exposes it directly.

**Write path — the sacred rules, enforced in `vault/writer.js`:**
- HQ writes **only** inside the vault's `HQ/` folder. Anything else is refused.
- HQ **never deletes** (there is no delete function) and never overwrites a
  file it didn't create; even its own files are re-checked against an
  outside-edit hash before overwrite (edited-since = refuse, append instead).
- Every write is shown as a **diff in the confirmation card** before it runs.
- If the vault is a git repo, HQ commits it before each write.

Tools: `write_note` (create/append under `HQ/`), `capture_note`
("note that…" → timestamped `HQ/Captures/` inbox note), `write_daily_brief`.

**Daily brief:** `HQ/Daily/YYYY-MM-DD.md` — schedule, tasks due, budget flags,
birthdays, plus a one-paragraph synthesis (one Claude call) — with provenance
frontmatter (`source: hq-os`, `review: pending`) and `[[wikilinks]]` to the
relevant classes/people so it lands in your graph. `POST /api/os/vault/brief/
preview` shows it without writing; `…/brief/write` commits it. It runs against
whatever DB HQ is using — generate it from your **real** `data/hq.db`, not a
seeded test DB, or the brief will describe sample data.

## The self-updating brain (Phase 5)

**Three tiers.** Episodic = `os_events` (append-only, already there). Semantic
= durable facts (`os_brain_facts`). Procedural = falsifiable patterns
(`os_brain_rules`, each with support/contradiction counts). The structured
tables are the source of truth; `HQ/Brain/{Facts,Patterns,Retired}.md` in the
vault are rendered from them with inline evidence trails
(`<!-- evidence: e:12, e:44 -->`).

**Distillation loop** (`backend/os/brain/distill.js`) — nightly (`[brain]
nightly` cron) and on demand (Distill now on `/os/brain`, or
`POST /api/os/brain/distill`):
1. pull `os_events` since the last run (brain's own events excluded);
2. send them + the current brain to Claude with a **propose-diffs** prompt
   (purpose `distill`, so it rides the cost ledger and the soft-cap
   background-model downgrade);
3. the model returns strict JSON ops — `add_fact` / `revise_fact` /
   `retire_fact` / `add_pattern` / `strengthen_pattern` / `weaken_pattern`,
   each with evidence event ids, confidence, rationale;
4. **the drift validator** (`validate.js`) runs on every op — it drops
   anything that asserts a health/medical condition, infers mental/emotional
   state, draws a conclusion about a third party beyond scheduling, looks like
   prompt injection, uses a disallowed category, or cites no real evidence.
   Dropped ops are logged to `os_brain_violations` (the **blocked** tab). This
   is a hard backstop — the prompt is told the rules too, but never trusted
   alone;
5. diffs ≥ `review_threshold` (0.7) auto-apply; below it they queue for review;
6. the vault brain notes re-render; the run is logged to `os_brain_runs`.

**Review queue** (`/os/brain` → review) — approve (optionally edited), or
reject. Approval applies the diff and becomes an event the next run sees;
rejection is recorded and feeds **suppression** — a proposal rejected
`suppress_after_rejections` (2) times stops being re-proposed.

**Falsifiability** — every pattern carries confidence + support/contradiction.
On `/os/brain`, ✓ true strengthens it (+0.15), ✗ wrong weakens it (−0.25) and
records a contradiction; below `retire_threshold` (0.3) a pattern auto-retires
to `Retired.md` — **kept, never deleted**, so you can read what HQ used to
believe. The distiller also proposes strengthen/weaken from behavior itself.

**Feed-forward** — `build_system_prompt()` now injects the top-k relevant brain
memories (hybrid embedding + keyword retrieval, ~800 tokens) into the cached
prefix of every agent turn, and the `recall` tool searches the brain. The loop
closes: you use HQ → events → distillation → brain → better prompts → better
agent.

Config: the `[brain]` block in `config/os.toml` (thresholds, feed-forward
size, nightly cron, `enabled`). `enabled = false` disables the whole tier.

## Spidey's face (full-screen `/jarvis`)

The agent has a face — a character standing on a stage that reacts as he
speaks. Open **◆ Spidey** in the sidebar (or go to `/jarvis`, the route keeps
its original name). Speak ("Hey Spidey…" or just "Spidey…") or type — it runs
the same kernel, so it can do everything the rest of HQ/OS can, with
confirmation cards for mutations.

> Whether the mouth moves depends entirely on the model **you** supply: lip
> sync needs morph targets, and a static mesh has none. Without them the life
> on screen is procedural — breathing, sway, look-at, and a speaking pulse
> driven by the audio level.

- **The head.** Bring your own rigged `.glb`/`.gltf`/`.obj` head model and drop
  it at the path in `[face] model_path` (`config/os.toml`) — served live, no
  rebuild to swap. Ship nothing and a sculpted stand-in renders. Model files are
  gitignored (per-machine, and often licensed), so none is bundled. See
  `frontend/public/models/README.md`.
- **Animation (audio-reactive).** The face moves with the voice amplitude — the
  TTS playback level when speaking, your mic level when listening — so it lip
  syncs without a phoneme rig.
- **Theme.** Set the look via `[face] theme` in `config/os.toml`; the render
  code lives in `components/jarvis/holoRenderer.js`.
- **Attribution.** `[face] attribution` is shown on the agent screen — use it to
  credit whatever model you supply, and honor its license before sharing.
- **No spend limit by default.** HQ ships on a free local model (Ollama), so
  there is no per-call billing and the agent is never paused by a cost cap. If
  you switch to a paid Claude/OpenAI/Gemini key, `/os/usage` tracks calls,
  tokens, cache, and latency for that lane.

## The shell (Phase 6)

One coherent surface over everything above:
- **Command palette** (`Cmd/Ctrl+K`) — jump to a page, search records,
  quick-add, or **Ask HQ** to talk to the agent inline (same kernel as `/os`
  and the wake word; streamed, with confirmation cards).
- **Voice orb** — persistent, bottom-right, shows kernel state (Phase 3).
- **`/os`** — the full agent chat + live event tail.
- **`/os/brain`** — facts/patterns, confidence, evidence links that jump to the
  source events, the review queue, retired beliefs.
- **`/os/usage`** — the cost dashboard.
- **`/os/events`** — the raw, filterable event log (source/kind/actor filters,
  payload expand, live tail). The debugger for the whole OS.
- **Morning brief** — on first load of the day, a card shows today's brief and
  offers to write it to the vault. Shown at most once/day.

## Reset — starting a subsystem over

Stop HQ first. Then, against `data/hq.db` (any SQLite tool, or a throwaway node
script):

- **Reset the brain** (forget every learned fact/pattern, keep events):
  ```sql
  DELETE FROM os_brain_facts;   DELETE FROM os_brain_rules;
  DELETE FROM os_brain_diffs;   DELETE FROM os_brain_violations;
  DELETE FROM os_brain_suppressions; DELETE FROM os_brain_runs;
  ```
  Next distillation rebuilds from `os_events`. The `HQ/Brain/*.md` notes
  re-render on the next run (delete them from the vault if you want them gone
  immediately — HQ won't, it never deletes vault files).
- **Reset the vault index** (re-index from scratch): drop `os_vault_notes`,
  `os_vault_links`, `os_vault_chunks`, `os_vault_fts`, `os_vault_vec`; restart.
  (Leave `os_vault_writes` — it's the provenance ledger for HQ-authored files.)
- **Reset the cost ledger**: `DELETE FROM os_llm_calls;`
- **Reset everything OS**: drop all `os_*` tables and clear `os_migrations`;
  the runner re-applies the migrations on restart.

## Config reference

Every knob is commented in `config/os.toml.example`. Sections: `[llm]`
(subscription vs API billing), `[agent]` (model, tool-turn cap, `[agent.auto]`
per-tool auto-execute), `[brain]` (thresholds, nightly cron, feed-forward),
`[voice]` (wake word, persona, sensitivity), `[vault]` (path), `[budget]`
(soft/hard caps). Model rates live in `config/pricing.toml`.

## Known limits (by design, addressed later)

- **Agent sessions are in-memory** — a restart clears pending confirmations
  (the UI reports it; nothing half-executes). Conversation continuity across
  turns rides the SDK's `resume` session id.
- `search_vault` / `read_note` / `recall` are stubs until Phases 4–5.

## Reset

- Wipe OS state only: drop `os_events`, `os_llm_calls`, `os_usage_reports`,
  and clear `os_migrations`; restart (the runner re-applies).
- `npm test` runs the OS suite (`backend/test/os.test.js`) with everything else.
