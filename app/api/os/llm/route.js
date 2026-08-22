// Which model lane HQ is using, what else this machine could use, and one POST
// to switch between them.
//
// The terminal already has `npm run os:setup`. This is the same choice from
// inside the app, because lite mode's promise is that you can install HQ with
// no AI and add one later — and "later" should not mean "find a terminal".
//
// What it will NOT do: install anything. Adding the Claude package or pulling
// an Ollama model is a several-hundred-megabyte download, and an HTTP request
// is the wrong place to start one. When a lane needs something fetched, the
// reply names the one command that fetches it.
//
// (Not to be confused with /api/os/brain, which is the nightly memory.)
import { getOsConfig, setConfigValue } from '@/backend/os/config';
import { agentEnabled, claudeSdkInstalled, llmConfigured } from '@/backend/os/llm/client';
import { resolveProvider, fallbackConfigured, fallbackMode } from '@/backend/os/llm/fallback';
import { emit } from '@/backend/os/events';
import { jsonControlPlane, body } from '@/lib/http';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const claudeLogin = () =>
  existsSync(path.join(process.env.USERPROFILE || process.env.HOME || '', '.claude', '.credentials.json'));

/** Ask the local Ollama what it has. Short timeout: this runs on page load. */
async function ollamaStatus(baseUrl) {
  const root = (baseUrl || 'http://127.0.0.1:11434/v1').replace(/\/v1\/?$/, '');
  try {
    const r = await fetch(`${root}/api/tags`, { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return { running: false, url: root, models: [] };
    const data = await r.json();
    return { running: true, url: root, models: (data.models || []).map((m) => m.name).slice(0, 12) };
  } catch {
    return { running: false, url: root, models: [] };
  }
}

async function state() {
  const cfg = getOsConfig();
  const provider = resolveProvider();
  const ollama = provider?.name === 'ollama' ? await ollamaStatus(provider.base_url) : null;
  return {
    enabled: agentEnabled(),
    ready: llmConfigured(),
    claude: {
      installed: claudeSdkInstalled(),
      login: claudeLogin(),
      key: Boolean(process.env.ANTHROPIC_API_KEY),
      prefer: cfg.llm.prefer === 'api' ? 'api' : 'subscription',
      // The one command that makes this lane usable, when it isn't yet.
      install_command: 'npm run os:ai',
    },
    fallback: {
      enabled: cfg.llm.fallback?.enabled === true,
      configured: fallbackConfigured(),
      mode: fallbackMode(),
      provider: provider?.name || null,
      model: provider?.model || null,
      base_url: provider?.base_url || null,
      needs_key: Boolean(provider?.api_key_env) && !process.env[provider.api_key_env],
      key_env: provider?.api_key_env || null,
    },
    ollama,
    install_model_command: 'npm run os:model',
  };
}

export async function GET() {
  return jsonControlPlane(await state());
}

// Coherent presets rather than a pile of independent switches: half-applied
// states ("Claude selected, local lane still forced") are how you get an agent
// that silently answers from the wrong model.
const PRESETS = {
  none:   [['agent.enabled', false]],
  claude: [['agent.enabled', true], ['llm.prefer', 'subscription'], ['llm.fallback.mode', 'auto']],
  api:    [['agent.enabled', true], ['llm.prefer', 'api'], ['llm.fallback.mode', 'auto']],
  ollama: [['agent.enabled', true], ['llm.fallback.enabled', true],
    ['llm.fallback.mode', 'force'], ['llm.fallback.provider', 'ollama']],
};

export async function POST(req) {
  const { choice, model } = await body(req);
  const preset = PRESETS[choice];
  if (!preset) {
    return jsonControlPlane(
      { error: `Unknown choice '${choice}'. Expected: ${Object.keys(PRESETS).join(', ')}.` },
      { status: 400 }
    );
  }
  const changes = [...preset];
  // Only for the local lane, and normally a tag the user picked from the list
  // this route reported — setConfigValue validates the characters either way.
  if (choice === 'ollama' && model) changes.push(['llm.fallback.model', model]);

  try {
    for (const [key, value] of changes) setConfigValue(key, value);
  } catch (e) {
    return jsonControlPlane({ error: e.message }, { status: 400 });
  }
  emit({ source: 'system', kind: 'config.changed', actor: 'user', payload: { llm: choice, model: model || null } });

  // Turning the AI on is inert until something is actually reachable, so the
  // reply is the fresh state — the UI shows what is still missing instead of
  // letting the first question fail.
  return jsonControlPlane({ ...(await state()), applied: choice });
}
