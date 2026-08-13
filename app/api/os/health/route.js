// HQ/OS API surface. Tokens stream over the /api/os/ws websocket; these
// endpoints carry commands and final results.
//
// Everything under app/api/os/** responds with jsonControlPlane (never masked):
// this plane carries the agent/config/protocol state the UI needs to stay
// truthful, and it is how Content Protocol gets turned back OFF. Enforced by
// backend/test/mask-discipline.test.js.
import { getOsConfig } from '@/backend/os/config';
import { llmConfigured, billingMode, agentEnabled } from '@/backend/os/llm/client';
// bridge, never voice/index.js — index.js spawns a Worker that Next's bundler
// cannot resolve, which fails the build outright.
import { voiceRunning } from '@/backend/os/voice/bridge';
import { jsonControlPlane } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = getOsConfig();
  return jsonControlPlane({
    ok: true,
    // The AI master switch. false = lite mode: the UI hides every agent
    // surface (Spidey, the orb, Ask HQ) instead of offering things that refuse.
    agent: agentEnabled(),
    llm: llmConfigured() ? 'configured' : 'missing_credentials',
    billing: billingMode(),
    model: cfg.agent.model,
    voice: cfg.voice.enabled,
    voice_running: voiceRunning(),
    wake_word: cfg.voice.wake_word,
    web: cfg.agent.web.enabled,
    system: cfg.agent.system.enabled
      ? { enabled: true, write: cfg.agent.system.allow_write, exec: cfg.agent.system.allow_exec }
      : { enabled: false },
    vault: cfg.vault.path ? 'configured' : 'not_configured',
    face_theme: cfg.face?.theme || 'spidey',
    face_attribution: cfg.face?.attribution || '',
  });
}
