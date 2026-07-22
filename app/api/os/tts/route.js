// One-shot TTS for typed turns — the Jarvis page speaks its text replies with
// the same Piper voice the mic pipeline uses. Returns a WAV; 503 when the
// voice pipeline isn't running (disabled, or models missing).
//
// bridge, never voice/index.js: index.js spawns the sherpa-onnx Worker, which
// Next's bundler cannot resolve. The bridge reaches the live pipeline that
// server.js started, through the process-wide registry.
import { synthesize, pcmToWav, voiceRunning } from '@/backend/os/voice/bridge';
import { jsonControlPlane, body } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const text = ((await body(req))?.text || '').trim();
  if (!text) return jsonControlPlane({ error: 'text required' }, { status: 400 });
  if (!voiceRunning()) return jsonControlPlane({ error: 'voice pipeline not running' }, { status: 503 });
  try {
    const r = await synthesize(text);
    if (!r) return jsonControlPlane({ error: 'synthesis unavailable' }, { status: 503 });
    return new Response(pcmToWav(r.pcm, r.sampleRate), {
      headers: { 'content-type': 'audio/wav' },
    });
  } catch (e) {
    console.error('[os/voice] tts failed:', e);
    return jsonControlPlane({ error: e.message }, { status: 500 });
  }
}
