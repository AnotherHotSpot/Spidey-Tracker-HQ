// The fallback lane: HQ's OPT-IN second way to reach a model, for when Claude
// is unreachable (login expired, API down) or when the user deliberately wants
// another brain (a local Ollama model, ChatGPT, Gemini). OFF by default —
// [llm.fallback] in config/os.toml turns it on; until then HQ keeps its
// original invariant (one provider, the Claude subscription).
//
// One protocol covers every target: the OpenAI chat-completions API, which
// OpenAI speaks natively, Gemini exposes at its /openai compatibility path,
// Ollama serves at localhost:11434/v1, and most self-hosted stacks
// (LM Studio, llama.cpp server, vLLM) also implement. So this file is a single
// plain-fetch client, not one SDK per vendor — no new dependencies.
//
// Parity with the Claude lane (client.js), deliberately kept:
//   • Same tool registry (TOOLS), same exposure filter (system/web/forge
//     gating), same TOOL_PREFIX names into the SAME kernel gate — mutate and
//     system tools still confirm, the taint wall still applies, reads flow.
//   • Every run writes one os_llm_calls ledger row (billing = "fallback:<name>").
//   • Streams text deltas to onText, honors the kernel's AbortController.
// What it can't do: the Agent SDK's session resume. The fallback keeps its own
// in-memory transcript per HQ session instead (client.js shadow-records Claude
// turns into it, so a mid-conversation failover still has the recent context).
// The Scout and the Forge stay Claude-only — their tools error cleanly if
// Claude is down.
import { getOsConfig } from '../config.js';
import { TOOLS, toolByName } from '../agent/tools.js';
import { expertiseFor } from './expertise.js';
import { emit } from '../events.js';
import { singleton } from '../../runtime.js';
// Circular import with client.js (it imports this file) — safe because every
// binding here is only dereferenced at call time, never at module evaluation.
import { recordLlmCall, costFromUsage, LlmUnavailableError, TOOL_PREFIX } from './client.js';

// ---- provider resolution ---------------------------------------------------

// Preset endpoints. `api_key_env` names the env var (hq/.env) holding the key —
// the key itself never appears in config. Ollama is local and keyless.
const PRESETS = {
  // granite4.1:8b won HQ's bake-off (2026-08-02): non-thinking, disciplined
  // function calling over the 47-tool surface. Reasoning models (qwen3.5)
  // need reasoning_effort = "none" and still fabricate tool results.
  ollama: { base_url: 'http://127.0.0.1:11434/v1', api_key_env: '', model: 'granite4.1:8b' },
  openai: { base_url: 'https://api.openai.com/v1', api_key_env: 'OPENAI_API_KEY', model: 'gpt-4o-mini' },
  gemini: {
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    api_key_env: 'GEMINI_API_KEY',
    model: 'gemini-2.5-flash',
  },
  custom: { base_url: '', api_key_env: '', model: '' },
};

/**
 * Resolve [llm.fallback] into a concrete target: preset defaults overridden by
 * whatever the config names. Returns null when the target is incomplete
 * (unknown provider, or custom without base_url/model).
 */
export function resolveProvider(fb = getOsConfig().llm.fallback || {}) {
  const name = fb.provider || 'ollama';
  const preset = PRESETS[name];
  if (!preset) return null;
  const base_url = (fb.base_url || preset.base_url).replace(/\/+$/, '');
  const model = fb.model || preset.model;
  const api_key_env = fb.api_key_env || preset.api_key_env;
  if (!base_url || !model) return null;
  // reasoning_effort (optional) rides every request when set. For reasoning
  // models this is the difference between usable and useless as a voice
  // assistant: qwen3.5 on Ollama thinks for MINUTES unless told not to —
  // "none" disables thinking entirely (Ollama ignores an OpenAI-style
  // `think: false`, this is the field its /v1 endpoint actually honors).
  return { name, base_url, model, api_key_env, reasoning_effort: fb.reasoning_effort || '' };
}

/** True when the fallback lane is enabled AND actually reachable on paper
 *  (provider resolves, and its key env var is set if one is required). */
export function fallbackConfigured() {
  const fb = getOsConfig().llm.fallback || {};
  if (fb.enabled !== true) return false;
  const p = resolveProvider(fb);
  if (!p) return false;
  return !p.api_key_env || Boolean(process.env[p.api_key_env]);
}

/** 'off' | 'auto' (failover only) | 'force' (every turn routes here). */
export function fallbackMode() {
  if (!fallbackConfigured()) return 'off';
  return (getOsConfig().llm.fallback.mode === 'force') ? 'force' : 'auto';
}

// ---- per-session transcript (the fallback's substitute for SDK resume) -----

// Shared across both module graphs (see backend/runtime.js) for the same
// reason the kernel's session map is: voice turns run in server.js's graph,
// chat turns in Next's.
const transcripts = singleton('os.llm.fallback.transcripts', () => new Map());
const HISTORY_MAX_MESSAGES = 24; // 12 exchanges — bounded, oldest pair evicted

function rememberTurn(sessionTag, prompt, text) {
  if (!sessionTag || !text) return;
  const arr = transcripts.get(sessionTag) || [];
  arr.push({ role: 'user', content: prompt }, { role: 'assistant', content: text });
  while (arr.length > HISTORY_MAX_MESSAGES) arr.splice(0, 2);
  transcripts.set(sessionTag, arr);
}

/** client.js calls this after every successful CLAUDE turn (auto mode), so a
 *  mid-conversation failover starts with the recent history, not amnesia. */
export function noteClaudeTurn(sessionTag, prompt, text) {
  rememberTurn(sessionTag, prompt, text);
}

// ---- tool surface ----------------------------------------------------------

// Identical exposure filter to the Claude lane's buildHqServer: capability
// gates shape the tool LIST, the kernel gate shapes each CALL.
function activeTools() {
  const cfg = getOsConfig();
  return TOOLS.filter((t) => {
    if (t.access === 'system' && !cfg.agent.system.enabled) return false;
    if (t.name === 'research' && !cfg.agent.web.enabled) return false;
    if (t.name === 'update_self' && cfg.agent.forge?.enabled !== true) return false;
    return true;
  });
}

function toolDefs() {
  return activeTools().map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

// Gate + execute one tool call, mirroring the Claude lane's MCP handler.
// EVERY call goes through canUseTool (the kernel gate) — there is no
// allowedTools pre-approval here, so reads are allowed by the gate itself and
// mutate/system still confirm. Errors come back as data, never as a throw.
async function executeGatedTool({ name, rawArgs, canUseTool, onToolStart, sessionTag, signal }) {
  let args;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return JSON.stringify({ error: `Malformed JSON arguments for ${name}.` });
  }
  const t = toolByName[name];
  if (!t) return JSON.stringify({ error: `${name} is not an HQ/OS tool.` });
  if (canUseTool) {
    const verdict = await canUseTool(TOOL_PREFIX + name, args, { signal });
    if (verdict?.behavior !== 'allow') {
      return JSON.stringify({ error: verdict?.message || 'Denied.' });
    }
    args = verdict.updatedInput ?? args;
  }
  try { onToolStart?.(t.name, t.access); } catch { /* advisory only */ }
  emit({
    source: 'agent', kind: 'agent.tool_called', actor: 'agent', sessionId: sessionTag,
    payload: { tool: t.name, access: t.access, input: args },
  });
  let out;
  try {
    out = (await t.run(args)) ?? { ok: true };
  } catch (e) {
    out = { error: e.message };
  }
  return JSON.stringify(out);
}

// ---- the wire --------------------------------------------------------------

// One POST /chat/completions. Streams (SSE) when onText is given, plain JSON
// otherwise; tolerates a server that answers JSON despite stream=true.
async function chatOnce({ provider, model, messages, tools, maxTokens, signal, onText, fetchImpl }) {
  const doFetch = fetchImpl || fetch;
  const headers = { 'content-type': 'application/json' };
  if (provider.api_key_env) headers.authorization = `Bearer ${process.env[provider.api_key_env]}`;
  // ALWAYS request a stream, even when nobody is listening for deltas. Node's
  // fetch (undici) enforces a 300s headers timeout, and a local 8B model
  // composing a long answer routinely exceeds that before the first byte —
  // which surfaced as a bogus "provider unreachable" mid-generation. Streaming
  // makes the server emit tokens continuously, so neither the headers nor the
  // body idle timeout is ever approached. The deltas are simply accumulated
  // when there is no onText.
  const stream = true;
  const body = { model, messages, max_tokens: maxTokens, stream };
  if (provider.reasoning_effort) body.reasoning_effort = provider.reasoning_effort;
  if (tools?.length) body.tools = tools;
  // stream_options is OpenAI-specific; other servers may 400 on unknown fields.
  if (provider.name === 'openai') body.stream_options = { include_usage: true };

  let res;
  try {
    res = await doFetch(`${provider.base_url}/chat/completions`, {
      method: 'POST', headers, body: JSON.stringify(body), signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new LlmUnavailableError(
      `Fallback provider '${provider.name}' unreachable at ${provider.base_url} ` +
        `(${e.cause?.code || e.message})` +
        (provider.name === 'ollama' ? ' — is Ollama running? (`ollama serve`)' : '')
    );
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 400);
    if (res.status === 401 || res.status === 403) {
      throw new LlmUnavailableError(
        `Fallback provider '${provider.name}' rejected the credentials (HTTP ${res.status}). ` +
          `Check ${provider.api_key_env || 'the endpoint'} in hq/.env. ${detail}`
      );
    }
    throw new Error(`Fallback provider '${provider.name}' returned HTTP ${res.status}: ${detail}`);
  }

  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('text/event-stream')) {
    // Provider ignored stream:true and answered with one JSON body.
    const data = await res.json();
    const message = data.choices?.[0]?.message || { role: 'assistant', content: '' };
    if (message.content) onText?.(message.content);
    return { message, usage: data.usage || {}, finish: data.choices?.[0]?.finish_reason ?? null };
  }

  // SSE: accumulate content deltas (forwarding each to onText) and reassemble
  // tool_calls from their per-index fragments.
  const message = { role: 'assistant', content: '', tool_calls: [] };
  let usage = {};
  let finish = null;
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let data;
      try { data = JSON.parse(payload); } catch { continue; }
      if (data.usage) usage = data.usage;
      const choice = data.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        message.content += delta.content;
        onText?.(delta.content);
      }
      for (const tc of delta.tool_calls || []) {
        const i = tc.index ?? 0;
        message.tool_calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) message.tool_calls[i].id = tc.id;
        if (tc.function?.name) message.tool_calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) message.tool_calls[i].function.arguments += tc.function.arguments;
      }
    }
  }
  if (!message.tool_calls.length) delete message.tool_calls;
  return { message, usage, finish };
}

// ---- the fallback agent loop -----------------------------------------------

/**
 * Run one agent turn against the fallback provider. Same contract as
 * client.js's runAgentTurn (same inputs, same result shape) so the kernel
 * cannot tell the lanes apart, with two differences: `model` overrides are
 * ignored (Claude model names mean nothing to other providers — the
 * [llm.fallback] model always wins) and sessionId comes back null (the SDK
 * resume id must not be clobbered by a fallback turn).
 */
export async function runFallbackTurn({
  prompt,
  systemStable,
  systemVolatile,
  system, // one-shot form: a single system string instead of the stable/volatile pair
  sessionTag,
  purpose = 'chat',
  canUseTool,
  onText,
  onToolStart,
  maxTurns,
  abortController,
  plain = false,
  fetchImpl, // tests inject a fake fetch; production uses the global
  trace, // optional latency trace (backend/os/trace.js) — instrumentation only
}) {
  const cfg = getOsConfig();
  const provider = resolveProvider();
  if (!provider) {
    throw new LlmUnavailableError('No usable fallback provider — check [llm.fallback] in config/os.toml.');
  }
  const model = provider.model;
  const billing = `fallback:${provider.name}`;
  const signal = abortController?.signal;
  // Domain expertise rides LAST in the system prompt so its rules are the
  // freshest thing the model read before the user's words — with a small model
  // that position measurably matters. Skipped for `plain` (composition calls
  // like brief synthesis have their own tight prompt and no tools to misuse).
  const { domain, block } = plain ? { domain: 'general', block: '' } : expertiseFor(prompt);
  const base = system ?? [systemStable, systemVolatile].filter(Boolean).join('\n\n');
  const sys = block ? `${base}\n\n${block}` : base;
  const history = plain ? [] : (transcripts.get(sessionTag) || []);
  const msgs = [{ role: 'system', content: sys }, ...history, { role: 'user', content: prompt }];
  const tools = plain ? [] : toolDefs();
  const cap = maxTurns || cfg.agent.max_tool_turns;
  const started = Date.now();
  if (block) {
    emit({
      source: 'agent', kind: 'agent.expertise_applied', actor: 'system', sessionId: sessionTag,
      payload: { domain, provider: provider.name, model },
    });
  }
  const toolCallNames = [];
  const usageTotal = { input_tokens: 0, output_tokens: 0 };
  let text = '';
  let finish = null;
  let numTurns = 0;
  let hitCap = false;

  trace?.note({ lane: `fallback:${provider.name}`, model, expertise: domain });
  try {
    for (;;) {
      if (numTurns >= cap) { hitCap = true; break; }
      // One HTTP round trip to the local/remote endpoint. On the Ollama lane
      // this is where nearly all of a turn's time lives, and a second round
      // trip after a tool call doubles it — so each is its own span.
      const turnSpan = trace?.begin('model.turn', { n: numTurns + 1, provider: provider.name });
      const { message, usage, finish: f } = await chatOnce({
        provider, model, messages: msgs, tools,
        maxTokens: cfg.agent.max_tokens, signal, onText, fetchImpl,
      });
      turnSpan?.end({
        tool_calls: message.tool_calls?.length || 0,
        output_tokens: usage.completion_tokens || 0,
      });
      numTurns += 1;
      usageTotal.input_tokens += usage.prompt_tokens || 0;
      usageTotal.output_tokens += usage.completion_tokens || 0;
      finish = f;
      if (message.tool_calls?.length) {
        msgs.push({ role: 'assistant', content: message.content || '', tool_calls: message.tool_calls });
        for (const call of message.tool_calls) {
          const name = call.function?.name || '';
          toolCallNames.push(name);
          const span = trace?.begin(`tool:${name}`, { lane: 'fallback' });
          const resultText = await executeGatedTool({
            name, rawArgs: call.function?.arguments, canUseTool, onToolStart, sessionTag, signal,
          });
          span?.end();
          msgs.push({ role: 'tool', tool_call_id: call.id || name, content: resultText });
        }
        continue;
      }
      text = message.content || '';
      break;
    }
  } catch (e) {
    recordLlmCall({
      session_id: sessionTag, model, purpose, billing,
      latency_ms: Date.now() - started, error: e.message,
      tool_calls_json: toolCallNames.length ? JSON.stringify(toolCallNames) : null,
    });
    throw e;
  }

  if (!plain) rememberTurn(sessionTag, prompt, text);
  const costUsd = costFromUsage(model, usageTotal); // 0 unless pricing.toml lists the model
  recordLlmCall({
    session_id: sessionTag, model, purpose, billing,
    input_tokens: usageTotal.input_tokens, output_tokens: usageTotal.output_tokens,
    stop_reason: finish, latency_ms: Date.now() - started, num_turns: numTurns,
    tool_calls_json: toolCallNames.length ? JSON.stringify(toolCallNames) : null,
    estimated_cost_usd: costUsd,
  });
  return {
    text,
    usage: usageTotal,
    costUsd,
    sessionId: null, // never overwrite the kernel's stored SDK resume id
    numTurns,
    stopReason: finish,
    subtype: hitCap ? 'error_max_turns' : 'success',
  };
}

/** One prompt -> text on the fallback provider: no tools, no history. The
 *  fallback twin of client.js's runOneShot (same injection posture: with no
 *  tools reachable, untrusted input has nothing to actuate). */
export async function runFallbackOneShot({ prompt, system, sessionTag, purpose = 'osiris', fetchImpl }) {
  const res = await runFallbackTurn({ prompt, system, sessionTag, purpose, plain: true, maxTurns: 1, fetchImpl });
  return res.text;
}
