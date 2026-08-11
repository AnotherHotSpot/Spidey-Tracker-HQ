// The agent kernel, Max-plan edition. The Claude Agent SDK owns the model
// loop (backend/os/llm/client.js is the only file that touches it); the
// kernel owns HQ sessions, the confirmation gate, and the checkpoint queue
// that bridges an in-flight run to the HTTP surface:
//
//   POST /agent/chat   -> start run  -> await next checkpoint
//   POST /agent/confirm-> resolve the gate promise -> await next checkpoint
//
// A checkpoint is either {confirmation_required} (a mutate tool is paused
// inside canUseTool) or {done|error|llm_unavailable}. Mutate tools without
// auto:true NEVER execute before the user approves — the SDK's canUseTool
// promise simply stays pending until /agent/confirm resolves it (15-minute
// timeout counts as declined, never as approved).
//
// Sessions are in-memory (restart clears pending confirmations; the UI says so).
import { randomUUID } from 'node:crypto';
import { runAgentTurn, LlmUnavailableError, TOOL_PREFIX, getWarmSession, peekWarmSession } from '../llm/client.js';
import { toolByName, summarizeAction } from './tools.js';
import { buildSystemPrompt } from './context.js';
import { decideWebUse } from './webgate.js';
import { isAutoTool, getOsConfig } from '../config.js';
import { buildActive } from '../protocols.js';
import { emit } from '../events.js';
import { broadcast } from '../ws.js';
import { startTrace } from '../trace.js';
import { singleton } from '../../runtime.js';

const CONFIRM_TIMEOUT_MS = 15 * 60 * 1000;
// A single turn asking for this many separate confirmations is a runaway batch
// (e.g. one calendar event per day for a month). Past the cap the kernel denies
// further asks and tells the model to batch instead of looping.
const MAX_CONFIRMS_PER_TURN = 5;
// Shared across both module graphs (see backend/runtime.js). Voice starts a
// turn through server.js's copy of the kernel; /api/os/agent/confirm resolves
// the gate through Next's bundled copy. A per-graph Map would mean the spoken
// mutate's confirmation card could never be approved from the browser — the
// confirm call would simply not find the session.
const sessions = singleton('os.kernel.sessions', () => new Map());

function getSession(id) {
  if (id && sessions.has(id)) return sessions.get(id);
  const sid = id || randomUUID();
  const s = {
    id: sid,
    sdkSessionId: null,
    running: false,
    pendingActions: new Map(), // actionId -> { resolve, action, timer }
    checkpoints: [],
    waiters: [],
    webUses: 0,
    tainted: false,     // has untrusted content (web/external) entered this context?
    taintReason: null,  // once tainted, privileged 'system' tools are refused
    killed: false,      // user hit the kill switch: deny every further tool call
    abort: null,        // AbortController for the in-flight SDK run
    runPromise: null,   // settles when the in-flight run has fully wound down
    trace: null,        // this turn's latency trace, for gates that run deep in the SDK
    confirmsThisTurn: 0,
    createdAt: Date.now(),
  };
  sessions.set(sid, s);
  return s;
}

function pushCheckpoint(session, payload) {
  const waiter = session.waiters.shift();
  if (waiter) waiter(payload);
  else session.checkpoints.push(payload);
}

function nextCheckpoint(session) {
  if (session.checkpoints.length) return Promise.resolve(session.checkpoints.shift());
  return new Promise((resolve) => session.waiters.push(resolve));
}

// Mark a session as having handled untrusted content. Once tainted, the
// privileged 'system' tools are refused for the rest of the session — privilege
// follows DATA PROVENANCE, not the current activity. A tainted context can
// never be un-tainted (you start a fresh conversation for system work); a web
// page read at 2:00 must not be able to arm a file-delete at 2:05.
function taintSession(session, reason) {
  if (session.tainted) return;
  session.tainted = true;
  session.taintReason = reason;
  emit({
    source: 'agent', kind: 'agent.session_tainted', actor: 'system', sessionId: session.id,
    payload: { reason },
  });
  broadcast({ type: 'agent.tainted', session_id: session.id, reason });
}

// Ask the user to approve one action, pausing the SDK run until /agent/confirm
// resolves (or the timeout declines it). Shared by 'mutate' and 'system' tools.
function requestConfirmation(session, name, input, opts, kind) {
  session.confirmsThisTurn += 1;
  if (session.confirmsThisTurn > MAX_CONFIRMS_PER_TURN) {
    emit({
      source: 'agent', kind: 'agent.confirm_flood', actor: 'system', sessionId: session.id,
      payload: { tool: name, count: session.confirmsThisTurn },
    });
    return Promise.resolve({
      behavior: 'deny',
      message:
        `Denied — this turn already asked for ${MAX_CONFIRMS_PER_TURN} separate confirmations. ` +
        'Stop proposing actions one at a time. Do it in ONE action instead (e.g. create_event with ' +
        'repeat/repeat_until covers a whole series), or summarize the remaining batch in one reply ' +
        'and let the user decide how to proceed.',
    });
  }
  const action = { id: randomUUID(), tool: name, input, kind, summary: summarizeAction(name, input) };
  // Time spent here is the USER thinking, not HQ being slow. It is on the
  // timeline so a "20-second turn" that was 18 seconds of waiting for a spoken
  // "yes" reads as exactly that instead of looking like model latency.
  const confirmSpan = session.trace?.begin(`confirm:${name}`, { summary: action.summary, access: kind });
  emit({
    source: 'agent', kind: 'agent.action_proposed', actor: 'agent', sessionId: session.id,
    payload: { tool: name, input, summary: action.summary, action_id: action.id, access: kind },
  });
  broadcast({ type: 'agent.confirm', session_id: session.id, actions: [action] });
  broadcast({ type: 'agent.state', session_id: session.id, state: 'awaiting_confirmation' });

  return new Promise((rawResolve) => {
    const resolve = (verdict) => {
      confirmSpan?.end({ behavior: verdict?.behavior });
      rawResolve(verdict);
    };
    const timer = setTimeout(() => {
      if (!session.pendingActions.delete(action.id)) return;
      emit({
        source: 'agent', kind: 'agent.action_rejected', actor: 'system', sessionId: session.id,
        payload: { tool: name, summary: action.summary, reason: 'timeout' },
      });
      resolve({ behavior: 'deny', message: 'Confirmation timed out — treat this as declined.' });
    }, CONFIRM_TIMEOUT_MS);
    session.pendingActions.set(action.id, { resolve, action, timer });
    opts?.signal?.addEventListener('abort', () => {
      if (!session.pendingActions.delete(action.id)) return;
      clearTimeout(timer);
      resolve({ behavior: 'deny', message: 'The run was aborted.' });
    });
    pushCheckpoint(session, {
      status: 'confirmation_required', session_id: session.id, actions: [action],
    });
  });
}

// The permission gate the SDK calls before every tool execution.
// Reasoning effort for this turn. Voice turns (`fast`) run at agent.voice_effort
// (default 'low' — 'off' disables the override); everything else, and every
// Build Mode turn, leaves effort undefined so the SDK default applies. A
// changed effort re-boots the warm child (its effort is fixed at creation).
function effortFor(fast, cfg) {
  if (!fast || buildActive()) return undefined;
  const level = cfg.agent.voice_effort ?? 'low';
  return level === 'off' ? undefined : level;
}

function gate(session, fullName, input, opts) {
  const name = fullName.startsWith(TOOL_PREFIX) ? fullName.slice(TOOL_PREFIX.length) : fullName;

  // The user hit the kill switch — the run is being aborted; nothing else may
  // execute or ask for confirmation in the meantime.
  if (session.killed) {
    return Promise.resolve({
      behavior: 'deny',
      message: 'The user hit the stop switch. End the turn immediately — no more tools, no more proposals.',
    });
  }

  // WS2: web built-ins — capped and domain-gated here (never in allowedTools).
  // Any allowed web use TAINTS the session (external content enters context).
  if (name === 'WebSearch' || name === 'WebFetch') {
    const verdict = decideWebUse({
      name, input,
      web: getOsConfig().agent.web,
      used: session.webUses,
    });
    emit({
      source: 'agent', kind: 'agent.web_use', actor: 'agent', sessionId: session.id,
      payload: {
        tool: name, allowed: verdict.allow, reason: verdict.reason ?? null,
        query: input?.query ?? null, url: input?.url ?? null,
      },
    });
    if (!verdict.allow) return Promise.resolve({ behavior: 'deny', message: verdict.reason });
    session.webUses += 1;
    taintSession(session, `web:${name}`);
    return Promise.resolve({ behavior: 'allow', updatedInput: input });
  }

  const tool = toolByName[name];
  if (!tool) {
    // Built-ins are disallowed at the SDK level too; this is defense in depth.
    return Promise.resolve({ behavior: 'deny', message: `${fullName} is not an HQ/OS tool.` });
  }

  // Privileged host/system tools: the powerful surface. Two independent gates
  // must both pass, plus confirmation for anything that writes or executes.
  if (tool.access === 'system') {
    const sys = getOsConfig().agent.system;
    if (!sys.enabled) {
      return Promise.resolve({
        behavior: 'deny',
        message: 'System access is disabled. Turn on [agent.system] in config/os.toml to allow it.',
      });
    }
    // The taint wall — the crux of the whole design.
    if (session.tainted) {
      emit({
        source: 'agent', kind: 'agent.system_blocked', actor: 'system', sessionId: session.id,
        payload: { tool: name, reason: session.taintReason },
      });
      return Promise.resolve({
        behavior: 'deny',
        message:
          `Refused. This conversation has handled untrusted content (${session.taintReason}), ` +
          'so system access is locked for the rest of it. Start a fresh conversation to use system tools.',
      });
    }
    // Read-only system tools run without a prompt (path confinement in the tool
    // is the gate); anything that writes or executes always confirms.
    if (tool.systemKind === 'read') {
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    return requestConfirmation(session, name, input, opts, 'system');
  }

  if (tool.access !== 'mutate' || isAutoTool(name)) {
    return Promise.resolve({ behavior: 'allow', updatedInput: input });
  }
  return requestConfirmation(session, name, input, opts, 'mutate');
}

// `trace` (optional): the voice orchestrator's latency trace for this turn, so
// the kernel's and the SDK's spans land on the SAME timeline as the mic/STT/TTS
// legs. A typed turn has no upstream trace, so one is started here — /os/agent
// chat turns are measured too, just without the audio legs.
export async function runTurn({ sessionId, utterance, deps, onToken, systemExtra, onToolStart, trace, fast = false }) {
  const session = getSession(sessionId);
  if (session.pendingActions.size) {
    // The user sent a new message instead of answering the card. That is a
    // conversational reply, not a confirmation — so decline the pending
    // action(s) (never auto-confirm) and hand their words to the paused run,
    // which resumes and answers them. Same escape hatch the voice path has;
    // without it, typed chat gets stuck on "resolve the confirmation first".
    const pending = [...session.pendingActions.values()];
    session.pendingActions.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      emit({
        source: 'agent', kind: 'agent.action_rejected', actor: 'user', sessionId: session.id,
        payload: { tool: p.action.tool, summary: p.action.summary, reason: 'superseded by new message' },
      });
      p.resolve({
        behavior: 'deny',
        message:
          `Not confirmed — the action was NOT executed. Instead of yes or no, the user said: "${utterance}". ` +
          'Treat that as their actual reply and respond to it; do not retry the action unless they clearly ask for it.',
      });
    }
    broadcast({ type: 'agent.state', session_id: session.id, state: 'thinking' });
    return nextCheckpoint(session);
  }
  if (session.running) {
    // An aborted run may not have settled yet (the kill switch races the next
    // utterance) — wait for it to wind down instead of bouncing with 'busy'.
    if (session.killed && session.runPromise) await session.runPromise.catch(() => {});
    if (session.running) {
      return { status: 'busy', session_id: session.id, error: 'The agent is still working on the last message.' };
    }
  }
  // The user cutting the last turn off is context the model needs: the next
  // words may extend the interrupted work or replace it entirely.
  const wasInterrupted = session.killed;
  session.killed = false; // a new utterance is new intent — un-kill the session
  // No spend gate: HQ/OS runs on the user's Claude subscription, which has no
  // per-call billing. The agent is never paused for a modeled-dollar cap.

  session.checkpoints.length = 0; // drop stale checkpoints from abandoned turns
  session.webUses = 0;            // per-turn web cap (WS2)
  session.confirmsThisTurn = 0;   // per-turn confirmation-flood cap
  session.abort = new AbortController();
  session.running = true;
  // Build Mode routes the turn to the heavier build_model (Opus); otherwise the
  // fast default (Sonnet) answers. Read fresh each turn so toggling the Build
  // protocol (by voice or in Settings) takes effect on the very next turn.
  const cfg = getOsConfig();
  const model = buildActive() ? (cfg.agent.build_model || cfg.agent.model) : cfg.agent.model;
  // Voice turns (`fast`) run at reduced reasoning effort: the traces showed
  // 1.6-2.3s of extended thinking on turns whose reply is one spoken sentence.
  // agent.voice_effort (default 'low', 'off' disables the override) — never
  // applied in Build Mode, where the user explicitly asked for full power.
  const effort = effortFor(fast, cfg);
  emit({
    source: 'agent', kind: 'agent.turn_started', actor: 'user', sessionId: session.id,
    payload: { utterance, model, build_mode: buildActive() },
  });
  broadcast({ type: 'agent.state', session_id: session.id, state: 'thinking' });

  // Latency instrumentation: context build / time-to-first-token / total, all
  // measured from turn start and reported in agent.responded (see /os/events).
  // The `tr` trace carries the same story at full resolution (every model round
  // trip, every tool) into data/trace/voice-latency.json.
  const tr = trace ?? startTrace({ source: 'text', sessionId: session.id, utterance });
  const ownsTrace = !trace; // a typed turn's trace ends when the turn does
  // The permission gate runs deep inside the SDK's callback, far from this
  // scope — it reads the trace off the session instead of being handed one.
  session.trace = tr;
  tr?.note({ model, build_mode: buildActive(), ...(effort ? { effort } : {}) });
  const tStart = performance.now();
  const ctxSpan = tr?.begin('context.build', { note: 'system prompt: schedule, brain memories, vault, status' });
  const { stable, volatile } = await buildSystemPrompt(utterance, { sessionId: session.id });
  const contextMs = Math.round(performance.now() - tStart);
  ctxSpan?.end({ stable_chars: stable?.length ?? 0, volatile_chars: volatile?.length ?? 0 });
  let tFirstToken = 0;
  const prompt = wasInterrupted
    ? '[The user interrupted your previous reply before it finished. Their message below may build on it or change direction — follow it, and do not resume the interrupted work unless it asks you to.] ' + utterance
    : utterance;
  // The voice persona + the per-turn dynamic block. The cold path sends it as
  // the volatile system slot (after the cache boundary); the warm path injects
  // it into the user message, since a warm child's system prompt is fixed at
  // creation. Same content either way.
  const dynamic = systemExtra ? `${volatile}\n\n${systemExtra}` : volatile;
  const onText = (delta) => {
    if (!tFirstToken) {
      tFirstToken = performance.now();
      tr?.mark('model.first_token');
    }
    broadcast({ type: 'agent.token', session_id: session.id, text: delta });
    onToken?.(delta);
  };
  const canUseTool = (name, input, opts) => gate(session, name, input, opts);
  // The cold, one-shot-per-turn call — HQ's original path, kept intact as the
  // warm session's fallback and the only path when warm_session is off or a
  // test injects its own runner.
  const coldArgs = () => ({
    prompt, model, effort, onToolStart, trace: tr, abortController: session.abort,
    systemStable: stable, systemVolatile: dynamic,
    resume: session.sdkSessionId ?? undefined,
    sessionTag: session.id, purpose: 'chat', onText, canUseTool,
  });
  // Warm engages only in real runtime (a test injecting deps.runAgentTurn keeps
  // the cold path so existing coverage is unchanged) and when configured on.
  const useWarm = !deps?.runAgentTurn && getOsConfig().agent.warm_session !== false;
  const execute = async () => {
    if (useWarm) {
      const warm = getWarmSession(session.id, { canUseTool });
      try {
        return await warm.runTurn({
          userText: prompt, dynamicContext: dynamic, systemStable: stable,
          model, effort, purpose: 'chat', onText, onToolStart, trace: tr,
        });
      } catch (e) {
        // A warm-infrastructure hiccup (child died, stream error, Claude
        // briefly unreachable) must never cost the user a turn: do THIS turn
        // cold. An interrupt (aborted) or a genuine model error propagates.
        if (!session.killed && (e?.isWarmInfra || e instanceof LlmUnavailableError)) {
          tr?.mark('warm.fallback_cold', { reason: e.message });
          return await runAgentTurn(coldArgs());
        }
        throw e;
      }
    }
    return (deps?.runAgentTurn ?? runAgentTurn)(coldArgs());
  };

  session.runPromise = execute()
    .then((res) => {
      session.running = false;
      session.abort = null;
      session.sdkSessionId = res.sessionId ?? session.sdkSessionId;
      tr?.mark('run.complete', {
        chars: (res.text || '').length, num_turns: res.numTurns, stop_reason: res.stopReason,
        cache_read_tokens: res.usage?.cache_read_input_tokens ?? 0,
        input_tokens: res.usage?.input_tokens ?? 0, output_tokens: res.usage?.output_tokens ?? 0,
      });
      if (ownsTrace) tr?.finish({ status: 'ok' });
      emit({
        source: 'agent', kind: 'agent.responded', actor: 'agent', sessionId: session.id,
        payload: {
          chars: (res.text || '').length, stop_reason: res.stopReason, subtype: res.subtype,
          num_turns: res.numTurns, cost_usd: res.costUsd,
          input_tokens: res.usage?.input_tokens, output_tokens: res.usage?.output_tokens,
          cache_read_tokens: res.usage?.cache_read_input_tokens,
          context_ms: contextMs,
          ttft_ms: tFirstToken ? Math.round(tFirstToken - tStart) : null,
          total_ms: Math.round(performance.now() - tStart),
        },
      });
      broadcast({ type: 'agent.state', session_id: session.id, state: 'idle' });
      pushCheckpoint(session, {
        status: 'done', session_id: session.id,
        text:
          res.subtype === 'error_max_turns'
            ? (res.text || '') + '\n(Stopped: hit the tool-turn cap — ask me to continue if needed.)'
            : res.text,
        usage: res.usage, cost_usd: res.costUsd,
      });
    })
    .catch((e) => {
      session.running = false;
      session.abort = null;
      tr?.mark('run.failed', { error: e.message, killed: session.killed });
      if (ownsTrace) tr?.finish({ status: session.killed ? 'interrupted' : 'error', error: e.message });
      for (const [, p] of session.pendingActions) clearTimeout(p.timer);
      session.pendingActions.clear();
      broadcast({ type: 'agent.state', session_id: session.id, state: 'idle' });
      pushCheckpoint(
        session,
        session.killed
          // Interrupted by the user (kill switch or wake-word barge-in): a
          // distinct status so no surface speaks or renders an error for it.
          ? { status: 'aborted', session_id: session.id }
          : e instanceof LlmUnavailableError
            ? { status: 'llm_unavailable', session_id: session.id, error: e.message }
            : { status: 'error', session_id: session.id, error: e.message }
      );
    });

  return nextCheckpoint(session);
}

/**
 * Hard-stop an in-flight run: the user hit the kill switch. Declines every
 * pending confirmation, denies all further tool calls (gate reads `killed`),
 * and aborts the SDK stream itself so the model stops generating. The next
 * runTurn on this session un-kills it — a new utterance is new intent.
 */
export function abortRun(sessionId, reason = 'aborted') {
  const session = sessions.get(sessionId);
  if (!session) return false;
  session.killed = true;
  for (const [id, p] of session.pendingActions) {
    session.pendingActions.delete(id);
    clearTimeout(p.timer);
    emit({
      source: 'agent', kind: 'agent.action_rejected', actor: 'user', sessionId: session.id,
      payload: { tool: p.action.tool, summary: p.action.summary, reason },
    });
    p.resolve({ behavior: 'deny', message: 'The user hit the stop switch. End the turn immediately.' });
  }
  // Warm session: interrupt() settles the turn as aborted and TEARS THE CHILD
  // DOWN (the SDK's own interrupt proved unreliable, so barge-in is a hard
  // kill — see llm/client.js). The next turn reboots a child; callers that
  // know another utterance is imminent (voice barge-in) should follow up with
  // prewarmSession() so that reboot overlaps the user's speech.
  const warm = peekWarmSession(sessionId);
  if (warm) { try { warm.interrupt(); } catch { /* already settled */ } }
  if (session.abort) {
    try { session.abort.abort(); } catch { /* already settled */ }
  }
  emit({ source: 'agent', kind: 'agent.run_aborted', actor: 'user', sessionId: session.id, payload: { reason } });
  broadcast({ type: 'agent.state', session_id: session.id, state: 'idle' });
  return true;
}

/**
 * Boot (or re-boot) the warm SDK child for a session WITHOUT running a turn,
 * returning the session id it warmed (creating the session when none was
 * passed). Callers should assign the return value back, so the turn that
 * follows lands on the very child this booted.
 *
 * Fired on voice barge-in — right after abortRun killed the child — and on
 * every wake word: the user is already speaking their command, and by the time
 * its transcript lands (~2-3s of speech + VAD endpointing + STT) the child is
 * up, so the turn takes the warm path instead of paying ~2s of sdk.startup.
 *
 * MEASURED (data/trace/voice-latency.jsonl, 71 turns): a warm turn reaches
 * first token in 52-330ms; a cold one spends 1841-2520ms in sdk.startup. Before
 * this accepted a null sessionId it bailed on the FIRST wake of every session —
 * the one turn the user is most likely to be waiting on — which is why 14 of
 * those 71 turns spawned cold.
 *
 * Fire-and-forget for the boot itself; never throws.
 */
export function prewarmSession(sessionId, { fast = false } = {}) {
  const cfg = getOsConfig();
  // Session creation stays SYNCHRONOUS so the id is available to the caller
  // immediately; only the child boot is deferred.
  const session = getSession(sessionId);
  if (cfg.agent.warm_session === false) return session.id;
  (async () => {
    const model = buildActive() ? (cfg.agent.build_model || cfg.agent.model) : cfg.agent.model;
    const effort = effortFor(fast, cfg);
    // Only the STABLE block matters here (it is what a child is built with);
    // the volatile block rides each turn's user message.
    const { stable } = await buildSystemPrompt('', { sessionId: session.id });
    const canUseTool = (name, input, opts) => gate(session, name, input, opts);
    getWarmSession(session.id, { canUseTool }).prewarm({ systemStable: stable, model, effort });
  })().catch(() => { /* best-effort: the next turn simply boots cold */ });
  return session.id;
}

// `heard` (optional): what the user actually said when it was neither a yes nor
// a no. The action is still declined (never auto-confirm), but the model gets
// the real reply to respond to, so the conversation continues instead of dying
// in a yes/no loop.
export async function resolveAction({ sessionId, actionId, approve, heard }) {
  const session = sessions.get(sessionId);
  if (!session) {
    return { status: 'error', error: 'No such session (server may have restarted).' };
  }
  const pending = session.pendingActions.get(actionId);
  if (!pending) return { status: 'error', error: 'Unknown or already-resolved action id.' };
  session.pendingActions.delete(actionId);
  clearTimeout(pending.timer);

  emit({
    source: 'agent',
    kind: approve ? 'agent.action_confirmed' : 'agent.action_rejected',
    actor: 'user', sessionId: session.id,
    payload: { tool: pending.action.tool, summary: pending.action.summary },
  });
  broadcast({ type: 'agent.state', session_id: session.id, state: 'thinking' });

  pending.resolve(
    approve
      ? { behavior: 'allow', updatedInput: pending.action.input }
      : {
          behavior: 'deny',
          message: heard
            ? `Not confirmed — the action was NOT executed. Instead of yes or no, the user said: "${heard}". ` +
              'Treat that as their actual reply and respond to it; do not retry the action unless they clearly ask for it.'
            : 'The user declined this action. Do not retry it; acknowledge and move on.',
        }
  );

  return nextCheckpoint(session);
}

export function sessionInfo(sessionId) {
  const s = sessions.get(sessionId);
  return s
    ? {
        id: s.id,
        running: s.running,
        pending: [...s.pendingActions.values()].map((p) => p.action),
        sdk_session: s.sdkSessionId,
        tainted: s.tainted,
        taint_reason: s.taintReason,
      }
    : null;
}
