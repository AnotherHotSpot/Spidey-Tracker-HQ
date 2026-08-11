# HQ/OS — Architecture

HQ/OS is an agentic operating layer grafted onto HQ, a local-first life
manager (Node + `node:sqlite`, Next.js/React). It was built additively:
existing HQ endpoints are untouched, all new tables are `os_`-prefixed, and new
code lives under `backend/os/` and `components/os/`. Everything runs on the
user's machine; the only outbound network call is to Claude, and it flows
through exactly one file.

## The diagram

```
                                 ┌──────────────────────────────────────────┐
   voice ("Hey Jarvis")          │                 THE KERNEL               │
   mic ─► browser AudioWorklet   │   backend/os/agent/kernel.js             │
        │  16k PCM               │   • per-utterance session + checkpoint   │
        ▼                        │     queue (bridges paused runs to HTTP)  │
   /api/os/voice ─► worker ──────►   • permission gate = canUseTool         │
   (sherpa-onnx: wake→VAD→STT)   │       - read/auto tools run              │
                                 │       - mutate tools PAUSE for a          │
   text (Cmd+K palette, /os) ────►         confirmation card                │
        │                        └───────────────┬──────────────────────────┘
        │  POST /api/os/agent/chat               │
        ▼                                        │ system prompt =
   ┌─────────────────────────────┐               │  stable(instructions)
   │  context.js                 │◄──────────────┘  [cached prefix] + volatile
   │  build_system_prompt()      │               │  (today's data + brain
   └─────────────────────────────┘               │   memories)
                                                  ▼
                                    ┌──────────────────────────────────────┐
   THE ONE DOOR TO CLAUDE  ────────►│ llm/client.js (Claude Agent SDK)     │
   (grep-proof: single import)     │ • Max-plan login, no API key         │
                                    │ • HQ tools as an in-process MCP      │
                                    │   server; CC built-ins disabled      │
                                    │ • writes 1 os_llm_calls row / call   │
                                    └──────────────┬───────────────────────┘
                                                   │ streamed tokens
                                                   ▼ (WebSocket /api/os/ws)
                                            browser UI + TTS

   TOOLS (backend/os/agent/tools.js)         DATA / SIDE EFFECTS
   ─ read:  query_schedule, list_tasks,      ─ HQ's own SQLite tables (reused
            query_budget, next_appointment,    business logic from routes/)
            search_vault, read_note, recall   ─ vault (Obsidian) via bridge
   ─ mutate: create_task, complete_task,      ─ os_events (append-only bus)
            create/reschedule_event,
            log_expense, write_note,
            capture_note, write_daily_brief

   THE SUBSTRATE + THE LOOP
   ┌────────────┐  emit()   ┌───────────────┐  nightly distill  ┌──────────┐
   │ every HQ   ├──────────►│ os_events     ├──────────────────►│  BRAIN   │
   │ action     │           │ (append-only, │  propose diffs    │ facts +  │
   │ (funnels + │           │  triggers     │  → validate       │ patterns │
   │  routes)   │           │  block U/D)   │  → apply/queue    │ (+vault  │
   └────────────┘           └───────────────┘  → render vault   │ notes)   │
                                    ▲                            └────┬─────┘
                                    │  feeds top-k memories back into │
                                    └──────── build_system_prompt ────┘
```

## Components (by phase)

1. **The kernel** — `os_events` is the append-only substrate (UPDATE/DELETE
   blocked by triggers). The agent kernel runs a tool loop; read tools execute
   freely, mutate tools pause behind a confirmation card. Sessions are
   in-memory with a checkpoint queue that lets a paused run resume over a
   second HTTP call. Migrations are numbered SQL files applied once by a runner.
2. **Usage & cost ledger** — `llm/client.js` is the sole path to Claude; every
   call writes one `os_llm_calls` row (tokens, cache, latency, modeled cost
   from `config/pricing.toml`). Budget caps downgrade background work / pause
   the agent. `/os/usage` visualizes it.
3. **Voice** — a worker thread runs wake word → VAD → STT → TTS entirely local
   (sherpa-onnx). The mic lives in the browser, PCM over a binary WebSocket.
   Barge-in, spoken confirmations, kill switch.
4. **The Obsidian bridge** — indexes the vault (frontmatter, wikilinks, tags,
   heading chunks) into FTS5 + local vector embeddings; `search_vault` is
   hybrid retrieval with one-hop link neighborhoods. Writes are confined to the
   vault's `HQ/` folder, never delete, never overwrite foreign files, always
   diffed first.
5. **The self-updating brain** — three tiers (episodic `os_events`, semantic
   facts, procedural falsifiable patterns). Nightly distillation proposes diffs
   with evidence + confidence; a hard validator blocks drift; low-confidence
   diffs go to a review queue; patterns decay when contradicted and retire
   (kept, not deleted). Top-k memories feed back into every turn.
6. **The shell** — one command palette (Cmd+K) that is the text twin of the
   wake word, the persistent voice orb, `/os/brain`, `/os/usage`, a raw
   `/os/events` debugger, and a morning brief on first load.

## Design decisions worth defending

- **One door to Claude.** A single file imports the SDK, so the cost ledger is
  complete by construction and the transport was swappable (direct API →
  Agent SDK / Max plan) without touching callers.
- **Structured store, rendered notes.** The brain and daily brief keep their
  truth in SQLite (confidence, evidence, support/contradiction math) and
  *render* human-readable Markdown into the vault. The vault is a view, not the
  database — so a user editing a brain note can't corrupt the model's state.
- **Two-layer drift defense.** The distiller is told the rules *and* a
  validator enforces them on its JSON output. Prompts are not trusted alone.
- **Append-only events, mutable score.** `os_events` and HQ's productivity
  `activity_events` are deliberately separate: the latter deletes on reversals
  to reflect current truth; the former never forgets, because the brain needs
  history.

## What I'd do differently

- **Session persistence.** Agent sessions (and pending confirmations) are
  in-memory; a restart drops them. A small `os_sessions` table would make the
  kernel restart-safe.
- **Brain retrieval at scale.** Brain items are embedded inline and scored in
  JS — fine for tens of items, wrong for thousands. It should graduate to the
  same `sqlite-vec` table the vault uses once the brain grows.
- **Distillation cost control.** Distillation sends raw events; at high volume
  it should pre-aggregate (counts, rollups) before spending tokens.
- **Voice STT.** NVIDIA Parakeet Unified EN 0.6B (int8 NeMo transducer,
  non-streaming) since v0.87.0 — replaced `whisper base.en`, whose accuracy and
  post-wake first-word clipping were the top voice complaints. Occasional
  clipping right after the wake phrase can still happen; a short post-wake
  buffer would help.

See `RUNBOOK.md` for setup and `THREAT_MODEL.md` for the security analysis.
