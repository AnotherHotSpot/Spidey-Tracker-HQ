// HQ/OS config: config/os.toml parsed once at import, deep-merged over
// defaults so a missing file or missing key never crashes — every knob has a
// sane default and os.toml only overrides what it names.
//
// A small set of "fetcher" knobs (web access, the Scout sandbox, and system
// access) can be flipped LIVE from the Jarvis ▸ Fetchers tab — the gates read
// getOsConfig() fresh on every turn, so mutating the in-memory config takes
// effect immediately, and setConfigValue also persists the change to os.toml
// (surgically, preserving comments) so it survives a restart.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { singleton } from '../runtime.js';
import { setTomlScalar } from '../lib/toml-scalar.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// HQ_OS_CONFIG lets a test (or an alternate profile) point at a different file
// without touching the real per-machine config.
const tomlPath = process.env.HQ_OS_CONFIG || path.join(root, 'config', 'os.toml');

const DEFAULTS = {
  agent: {
    // THE MASTER SWITCH for everything AI in HQ ("lite mode" when false).
    //
    // false = no agent, no voice, no brain distillation, no AI-assisted import,
    // no OSIRIS analyst — every model path refuses up front with a clean
    // LlmUnavailableError instead of reaching for a provider, and the UI hides
    // the agent surfaces entirely. The rest of HQ (calendar, classes, tasks,
    // budget, habits, résumé, internships, the map) is untouched: none of it
    // has ever needed a model.
    //
    // This is what the lite install path sets, and it is what makes the AI npm
    // packages genuinely optional — nothing imports them when it is off. Flip
    // it back on (here, in Spidey Settings, or by running `npm run os:model`)
    // any time.
    enabled: true,
    // Default model for interactive (chat) turns — fast. Build Mode swaps it.
    model: 'claude-sonnet-5',
    // Model used while Build Mode is active ("Activate Build Protocol").
    build_model: 'claude-opus-4-8',
    background_model: 'claude-haiku-4-5',
    max_tool_turns: 8,
    max_tokens: 16000,
    effort: 'high',
    // Reasoning effort for VOICE turns only ('low' | 'medium' | 'high' | 'off'
    // = no override). Spoken replies are 1-3 sentences; the traces showed
    // 1.6-2.3s of extended thinking per voice turn at default effort — 'low'
    // removes most of it. Build Mode always runs at full power regardless.
    voice_effort: 'low',
    // Warm session (backend/os/llm/client.js WarmClaudeSession): keep ONE Agent
    // SDK child alive per HQ session and feed it successive turns, instead of
    // spawning a fresh child every turn. Measured: warm follow-ups reach first
    // token in ~0.7s vs ~2.3s cold (and `claude -p` was ~2x slower than the SDK,
    // so this stays on the SDK). The first turn still pays the cold boot; the
    // cold path stays the automatic fallback if a warm child ever misbehaves.
    warm_session: true,
    // Close a warm child after this long with no turn (browser closed without a
    // clean teardown); the next turn simply reboots it. 0 disables the timer.
    warm_idle_ms: 900000, // 15 min
    // Persona dials (0-100), tuned live from the Jarvis Settings tab. `wit` =
    // how much dry humor/personality comes through; `depth` = how thorough his
    // answers are (spoken replies still stay brief). Fed into the system prompt.
    wit: 50,
    depth: 50,
    auto: {}, // tool name -> true means mutate without confirmation
    forge: {
      // Self-update (the update_self tool → backend/os/agent/forge.js): Jarvis
      // editing HQ's own code. OFF by default — this is self-modification, so
      // it is opt-in like system access. Even when on: one confirmation per
      // update, taint wall applies, repo-confined edits, bash allowlist, git
      // checkpoint rollback, and the change only applies if npm test is green.
      enabled: false,
    },
    web: {
      // WS2: the agent's WebSearch/WebFetch built-ins. Off by default; every
      // use flows through the kernel's canUseTool gate (per-turn cap + domain
      // lists) — web tools are never pre-approved. Fetched pages are treated
      // as UNTRUSTED DATA (guardrail lives in the system prompt).
      enabled: false,
      max_uses_per_turn: 6, // combined searches + fetches per agent turn
      allow_domains: [],    // non-empty = only these (and subdomains) fetchable
      block_domains: [],    // always refused, wins over allow
      scout_model: '',      // Scout sub-agent model (empty = the main agent model)
    },
    system: {
      // System access — Jarvis reaching your actual machine (files, apps,
      // commands). OFF by default; this is the powerful, dangerous surface, so
      // it is opt-in and layered:
      //   • enabled      master switch for all host/system tools
      //   • allow_write  file writes/moves (else read-only)
      //   • allow_exec   launching apps / running commands
      //   • root_dirs    file tools are confined to these paths (empty = home)
      // The KERNEL additionally forbids every system tool the moment the
      // session has touched untrusted content (web/external) — privilege
      // follows data provenance, not the current activity. All system tools
      // are confirmation-gated and audited.
      enabled: false,
      allow_write: false,
      allow_exec: false,
      root_dirs: [],
    },
    scout: {
      // OS-level isolation of the Scout (Phase 5 of system access). The Scout is
      // the web-facing plane; with this on, the CLI child that parses raw web
      // content runs under Node's Permission Model (`--permission`): it can read
      // only its own code + the Claude login, write only the OS temp dir, and
      // cannot spawn processes or worker threads. A fully-hijacked Scout thus has
      // no local hands. On by default (pure hardening); flip to false as an
      // escape hatch if a future Node/SDK change needs a wider grant.
      // NOTE: runtime-enforced, not a kernel sandbox — see THREAT_MODEL Threat 6.
      os_sandbox: true,
    },
  },
  llm: {
    // subscription: use the Claude Code (Max plan) login; ANTHROPIC_API_KEY is
    // scrubbed from the agent process so nothing bills the API by accident.
    // api: use ANTHROPIC_API_KEY (pay-as-you-go) even when a login exists.
    prefer: 'subscription',
    fallback: {
      // HQ's default brain (backend/os/llm/fallback.js): any OpenAI-compatible
      // endpoint — Ollama (local), ChatGPT, Gemini's compat path, or a custom
      // base_url. This ships ENABLED and pointed at a local Ollama so a fresh
      // install has a working, keyless agent out of the box. With mode "auto"
      // and no Claude login it runs every turn; add a Claude login and that
      // takes over automatically. Keys for cloud providers live in hq/.env
      // under the env var the provider preset names (api_key_env overrides it).
      enabled: true,
      mode: 'auto',       // auto = only when Claude is unavailable | force = every turn
      provider: 'ollama', // ollama | openai | gemini | custom
      model: '',          // empty = the provider preset's default model (granite4.1:8b)
      base_url: '',       // override the preset (required for provider = "custom")
      api_key_env: '',    // override the preset's key env var name
      // For reasoning models: sent as OpenAI-style reasoning_effort when set.
      // "none" turns thinking OFF (required for qwen3.5 on Ollama to be
      // responsive); empty = don't send the field.
      reasoning_effort: '',
      // Domain expertise (backend/os/llm/expertise.js): appends a security /
      // health / daily-life rule block to the local model's system prompt when
      // the turn matches that domain. This is the scaffolding a small local
      // model needs and a frontier model does not — it is what stops it
      // inventing CVE IDs, stating drug doses, or answering about the user's
      // own data without reading it. On by default; local lane only.
      expertise: true,
    },
  },
  voice: {
    enabled: false,
    wake_word: 'hey spidey',
    persona: 'spidey',        // spidey | none — spoken-reply style ('ice'/'jarvis' alias spidey)
    listen_window_ms: 8000,   // max wait for speech after the wake word
    confirm_window_ms: 12000, // max wait for a yes/no after a readback
    // Continuous conversation: after you wake him with his name, he keeps
    // listening for follow-ups (no need to repeat the name) until you go quiet
    // for conversation_window_ms or say a closing phrase ("that's all").
    conversation_mode: false,
    conversation_window_ms: 11000,
    // How long the mic stays open after a reply that ENDS IN A QUESTION ("want
    // me to go deeper on any of those?"), even with conversation_mode off —
    // otherwise HQ asks and immediately stops listening, so the answer needs
    // the wake word. Bounded: only when it asked, capped per wake, and it
    // closes with a spoken stand-down instead of silence.
    follow_up_window_ms: 15000,
    // Cascade breaker: max consecutive conversation-mode turns per wake. A
    // false wake near a TV used to snowball into hours of answered ambient
    // speech; now the session returns to wake-word idle after this many
    // follow-ups and saying the name refills the budget. All Ears is exempt.
    conversation_max_turns: 6,
    kws_threshold: 0.2,       // lower = more sensitive wake word
    // Audio replayed into the VAD when the wake word fires, so words spoken
    // between the end of the name and the spotter's verdict aren't lost
    // ("Spidey what's the time" said in one breath). 0 disables.
    wake_preroll_ms: 350,
    // Idle wake-net: while idle/thinking, transcribe speech IN MEMORY and wake
    // on a leading "Spidey" the keyword spotter missed. Unmatched transcripts
    // are discarded immediately — never posted, logged, or answered.
    wake_stt_verify: true,
    // Two-stage wake: a keyword-spotter hit must be CONFIRMED by transcribing
    // the pre-roll buffer and finding the wake word at its start. The spotter
    // is acoustic-only ("ice" lives inside nice/price/advice/"I see"); this is
    // what stops ambient media from waking HQ. ~100-200ms per hit, in memory.
    wake_verify: true,
    vad_barge_in: false,      // barge in on any speech (needs good echo cancel)
    vad_silence_ms: 700,      // trailing silence (ms) that ends an utterance; lower = snappier, risks clipping slow speech
    stt_threads: 2,
    // TTS engine: 'kokoro' (Kokoro-82M via kokoro-js — higher quality, the
    // default) or 'piper' (sherpa-onnx, lighter/faster).
    tts_engine: 'kokoro',
    // Kokoro voice. af_heart (default) is the one HQ is tuned for — warm US
    // English, the best-sounding of the set on Spidey's cadence. Others:
    // British males bm_george/bm_lewis/bm_daniel/bm_fable, US males am_puck/
    // am_michael. Full list: kokoro-js VOICES / hf.co/hexgrad/Kokoro-82M.
    kokoro_voice: 'af_heart',
    // fp32 (default) is the full-quality model and is what makes the voice
    // sound like a person instead of a phone tree. The quantized builds are
    // smaller but flatter, and on CPU they are not reliably faster (measured:
    // q8 and q4f16 both ran SLOWER than fp32 here). Drop to q8 only if the
    // ~330MB download or the RAM is a problem.
    kokoro_dtype: 'fp32',     // fp32 (default, best) | q8 | fp16 | q4
    // Piper fallback voice (when tts_engine = 'piper'), from the sherpa-onnx
    // tts-models release. Change it, run `npm run os:models`, restart HQ.
    tts_voice: 'en_GB-alan-medium',
    tts_speaker: 0,           // speaker id for multi-speaker voices (vctk etc.)
  },
  trace: {
    // Latency tracing (backend/os/trace.js): a millisecond timeline of every
    // voice/chat turn — capture, STT, context build, SDK startup, each model
    // round trip, thinking, every tool, synthesis, playback — written live to
    // data/trace/voice-latency.json. On by default: the cost is a few objects
    // per turn plus one debounced file write, and the alternative is debugging
    // voice latency blind.
    enabled: true,
    keep_turns: 40,    // turns retained in the JSON ring buffer (jsonl keeps all)
    jsonl: true,       // also append each finished turn to voice-latency.jsonl
    flush_ms: 120,     // debounce between file writes while a turn is running
    max_turn_ms: 180000, // a turn open longer than this is closed as 'timeout'
  },
  lock: {
    // Face-recognition lock screen (backend/os/lock.js + components/os/LockScreen).
    // OFF until you enroll: an enabled-but-unenrolled lock is ignored rather
    // than obeyed, so flipping this flag can never shut you out of your own app.
    enabled: false,
    // Re-lock after this many minutes with no request from the UI. 0 disables
    // the idle re-lock (launch-only locking).
    idle_minutes: 15,
    // true = the face is the ONLY way past the lock screen and the passphrase
    // field is hidden. Left false by default on purpose: a webcam that fails,
    // a dark room, or new glasses would otherwise cost you the app until you
    // edited this file by hand. The passphrase always works at the API level
    // regardless — this only controls whether the UI offers it up front.
    require_face: false,
  },
  face: {
    // The /jarvis full-screen agent stage: a comic-book panel that renders a
    // character model from frontend/public/models/. Model files are gitignored
    // (per-machine, often licensed) — supply your own rigged .glb; a procedural
    // stand-in draws until you do.
    theme: 'spidey',
    model_path: '/models/spidey.glb',
    // On-screen credit for the model YOU supply. Empty by default (nothing is
    // bundled); set it to honor your model's license before sharing.
    attribution: '',
  },
  brain: {
    enabled: true,
    review_threshold: 0.7,          // diffs below this go to /os/brain/review
    retire_threshold: 0.3,          // patterns below this auto-retire
    suppress_after_rejections: 2,   // reject a proposal this many times -> suppress
    max_events_per_run: 500,        // cap events fed to one distillation
    feed_forward_items: 6,          // top-k brain memories injected per agent turn
    nightly: '23 3 * * *',          // cron for the nightly distillation
  },
  vault: { path: '' },
  protocols: {
    // Voice-activated protocols: say "Activate <name> Protocol". Content, All
    // Ears, and Study are harmless toggles (always available). Deadman is the
    // dangerous one — a voice-only self-destruct, OFF here until you opt in.
    deadman: {
      // DANGER. When enabled, the spoken phrase "Activate Deadman Protocol"
      // followed by the confirmation passphrase "Confirm Deadman" PERMANENTLY
      // erases your HQ data with no recovery. There is deliberately NO API,
      // agent, or UI trigger — only the local microphone can fire it, so a
      // hijacked agent or a forged request never can.
      enabled: false,
      // "data" = the data/ folder (db + all backups + logs + models),
      // config/os.toml, and .env — every file holding your real data (app code
      // survives, so you can rebuild). "all" = the ENTIRE hq folder, literally
      // everything in it (source, node_modules, git history included).
      scope: 'data',
      confirm_window_ms: 30000, // window to speak the passphrase after arming
    },
    study: {
      // Pomodoro cycle (the default): focus_minutes of studying, break_minutes
      // off between rounds, and after `cycles` rounds a long_break_minutes
      // break closes the set. Set pomodoro = false for one plain countdown.
      pomodoro: true,
      focus_minutes: 25,
      break_minutes: 5,
      long_break_minutes: 15,
      cycles: 4,
      minutes: 60, // legacy single-countdown length (pomodoro = false only)
    },
  },
};

function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object'
        ? deepMerge(base[k], v)
        : v;
  }
  return out;
}

// ONE live config object for the whole process (backend/runtime.js). This
// module gets bundled into Next's graph as well as loaded by server.js; with a
// per-graph `let config`, setConfigValue() from the Fetchers route mutated
// Next's copy only — the server graph (voice turns, scheduler, kernel gates
// reached from voice) kept the stale values, including the system-access
// gates, until restart. The singleton makes "takes effect immediately" true.
const config = singleton('os.config', () => {
  try {
    return deepMerge(DEFAULTS, parse(readFileSync(tomlPath, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // A malformed os.toml should be loud, not silently defaulted.
      throw new Error(`[os] config/os.toml failed to parse: ${e.message}`);
    }
    console.warn('[os] config/os.toml not found — using defaults (see config/os.toml.example)');
    return deepMerge(DEFAULTS, {});
  }
});

export function getOsConfig() {
  return config;
}

export function isAutoTool(name) {
  const auto = config.agent.auto || {};
  // `all = true` trusts every MUTATE tool at once (the "full control" grant).
  // It never reaches 'system' tools or the Forge — their gates live in a
  // different branch of the kernel and always confirm.
  return auto.all === true || auto[name] === true;
}

// ---- live-editable "fetcher" knobs -----------------------------------------

// The ONLY settings the UI may change, an explicit allow-list — never accept an
// arbitrary dotted path from a request. Each maps to a `[section] key` in
// os.toml. `boolean` knobs are switches; `int` knobs are sliders (min/max).
// `danger` marks the ones the route makes the caller confirm before ARMING
// (arbitrary command execution).
export const EDITABLE = {
  // The AI master switch. Safe to expose: turning it OFF can only ever remove
  // capability, and turning it back ON is inert until a brain is reachable —
  // llmConfigured() still has to find Ollama, a Claude login, or a key.
  'agent.enabled':            { type: 'boolean', section: 'agent',        key: 'enabled' },
  'agent.web.enabled':        { type: 'boolean', section: 'agent.web',    key: 'enabled' },
  'agent.scout.os_sandbox':   { type: 'boolean', section: 'agent.scout',  key: 'os_sandbox' },
  'agent.system.enabled':     { type: 'boolean', section: 'agent.system', key: 'enabled' },
  'agent.system.allow_write': { type: 'boolean', section: 'agent.system', key: 'allow_write' },
  'agent.system.allow_exec':  { type: 'boolean', section: 'agent.system', key: 'allow_exec', danger: true },
  'agent.wit':                { type: 'int',     section: 'agent',        key: 'wit',   min: 0, max: 100 },
  'agent.depth':              { type: 'int',     section: 'agent',        key: 'depth', min: 0, max: 100 },
  // WHICH BRAIN. Editable so the Settings > AI card can switch lanes without a
  // terminal — the whole point of lite mode is that someone can install HQ
  // with no AI and add one later. None of these can reach anything on their
  // own: a provider still needs its credentials, and `agent.enabled` still
  // has to be true. Free-text values are constrained below.
  'llm.prefer':               { type: 'string',  section: 'llm',           key: 'prefer',      enum: ['subscription', 'api'] },
  'llm.fallback.enabled':     { type: 'boolean', section: 'llm.fallback',  key: 'enabled' },
  'llm.fallback.mode':        { type: 'string',  section: 'llm.fallback',  key: 'mode',        enum: ['auto', 'force'] },
  'llm.fallback.provider':    { type: 'string',  section: 'llm.fallback',  key: 'provider',    enum: ['ollama', 'openai', 'gemini', 'custom'] },
  'llm.fallback.model':       { type: 'string',  section: 'llm.fallback',  key: 'model' },
  'llm.fallback.base_url':    { type: 'string',  section: 'llm.fallback',  key: 'base_url' },
  'voice.conversation_mode':  { type: 'boolean', section: 'voice',        key: 'conversation_mode' },
  // Lock screen. Safe to expose as a plain toggle because lockActive() ignores
  // `enabled` until something is actually enrolled — flipping this on with no
  // passphrase set does nothing rather than sealing the user out.
  'lock.enabled':             { type: 'boolean', section: 'lock',         key: 'enabled' },
  'lock.require_face':        { type: 'boolean', section: 'lock',         key: 'require_face' },
  'lock.idle_minutes':        { type: 'int',     section: 'lock',         key: 'idle_minutes', min: 0, max: 240 },
};

// The current state of everything the Fetchers tab shows: the editable knobs
// plus read-only context (roots, model, voice, vault) so the tab is complete.
export function getEditableConfig() {
  const c = config;
  return {
    // The master switch, first because everything below it is moot when it is off.
    agent: { enabled: c.agent.enabled !== false },
    web: {
      enabled: c.agent.web.enabled,
      max_uses_per_turn: c.agent.web.max_uses_per_turn,
      allow_domains: c.agent.web.allow_domains || [],
      block_domains: c.agent.web.block_domains || [],
    },
    scout: { os_sandbox: c.agent.scout?.os_sandbox !== false },
    system: {
      enabled: c.agent.system.enabled,
      allow_write: c.agent.system.allow_write,
      allow_exec: c.agent.system.allow_exec,
      root_dirs: c.agent.system.root_dirs || [],
    },
    // persona dials (sliders)
    style: { wit: c.agent.wit ?? 50, depth: c.agent.depth ?? 50 },
    // voice: conversation_mode is editable; the rest is read-only context
    voice: {
      enabled: c.voice.enabled,
      wake_word: c.voice.wake_word,
      conversation_mode: c.voice.conversation_mode === true,
    },
    // read-only context
    model: c.agent.model,
    build_model: c.agent.build_model,
    vault: Boolean(c.vault.path),
  };
}

// Set one editable knob: validate against the allow-list, mutate the in-memory
// config so getOsConfig() reflects it on the next turn (no restart), then
// persist to os.toml. Throws on an unknown path or a type mismatch (BEFORE any
// write), so a bad request can never touch the file.
export function setConfigValue(path, value) {
  const spec = EDITABLE[path];
  if (!spec) throw new Error(`'${path}' is not an editable setting.`);
  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`'${path}' must be a boolean.`);
  } else if (spec.type === 'int') {
    if (!Number.isInteger(value)) throw new Error(`'${path}' must be a whole number.`);
    if (value < spec.min || value > spec.max) {
      throw new Error(`'${path}' must be between ${spec.min} and ${spec.max}.`);
    }
  } else if (spec.type === 'string') {
    if (typeof value !== 'string') throw new Error(`'${path}' must be text.`);
    if (spec.enum && !spec.enum.includes(value)) {
      throw new Error(`'${path}' must be one of: ${spec.enum.join(', ')}.`);
    }
    // setTomlScalar rewrites ONE whitespace-free token, so a value with a
    // space, a quote or a # would write a line it could not read back. Model
    // tags and endpoint URLs never need those characters.
    if (!spec.enum && !/^[A-Za-z0-9._:@/-]{1,200}$/.test(value)) {
      throw new Error(`'${path}' may only contain letters, digits and . _ : @ / -`);
    }
  }
  applyInMemory(config, path, value);
  const literal = spec.type === 'boolean' ? (value ? 'true' : 'false')
    : spec.type === 'string' ? JSON.stringify(value)
      : String(value);
  persist(spec.section, spec.key, literal);
  return { path, value };
}

function applyInMemory(cfg, path, value) {
  const parts = path.split('.');
  let node = cfg;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof node[parts[i]] !== 'object' || node[parts[i]] === null) node[parts[i]] = {};
    node = node[parts[i]];
  }
  node[parts[parts.length - 1]] = value;
}

function persist(section, key, literal) {
  let text = '';
  try { text = readFileSync(tomlPath, 'utf8'); } catch { text = ''; } // missing file -> create
  writeFileSync(tomlPath, setTomlScalar(text, section, key, literal), 'utf8');
}

// Re-exported so every existing importer (and config.test.js) keeps working.
export { setTomlScalar };
