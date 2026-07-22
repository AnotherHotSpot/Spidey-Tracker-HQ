// HQ/OS voice orchestrator (main thread). Bridges four things:
//   browser mic  --16k PCM-->  /api/os/voice websocket  -->  pipeline worker
//   worker transcripts        -->  agent kernel (voice persona)
//   kernel streamed tokens    -->  sentence splitter --> worker TTS --> client
//   mutate confirmations      -->  spoken readback + yes/no by voice
//
// With voice.enabled = false this module starts NOTHING: no worker, no
// websocket route, no listener thread. The models never load.
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { getOsConfig } from '../config.js';
import { modelsPresent, modelPaths, MODELS_DIR } from './download-models.mjs';
import { writeKeywordsFile } from './keywords.js';
import { SentenceSplitter, speakable, parseConfirmation, isConversationEnd, isSubstantiveReply, shouldRelisten, sanitizeTranscript, isLikelyHallucination } from './sentences.js';
import { runTurn, resolveAction, abortRun, sessionInfo } from '../agent/kernel.js';
import { emit } from '../events.js';
import { broadcast, registerWsRoute } from '../ws.js';
import { live } from './bridge.js';
import {
  matchProtocolCommand, isDeadmanConfirm, setProtocol, setStudyPaused, skipStudyPhase,
  fireDeadman, deadmanAvailable, allEarsActive, registerSpeaker,
} from '../protocols.js';
const PERSONAS = {
  jarvis:
    'Voice mode: your reply will be spoken aloud. Keep it to one to three short, natural sentences — no markdown, no lists, no URLs, round numbers sensibly. ' +
    'Persona: a JARVIS-style AI butler — composed, precise, dryly witty, quietly anticipating needs. Address the user as "sir" at most once per reply, where it lands naturally. ' +
    'When an answer comes from a lookup, name the source out loud in a few words (e.g., "per Reuters") so its origin is clear. Never state a fact you are unsure of as certain — say plainly when you are not sure.',
  none:
    'Voice mode: your reply will be spoken aloud. Keep it to one to three short, natural sentences — no markdown, no lists, no URLs. ' +
    'When an answer comes from a lookup, name the source in a few words. Never state a fact you are unsure of as certain.',
};

// Added when conversation mode is on: it shapes a warmer, conversational tone.
// In conversation mode the mic ALSO stays open turn-to-turn once a session is
// woken by name (see shouldRelisten), so follow-ups need no repeated wake word;
// this clause only colours the reply's style, the listening state lives below.
const CONVERSATION_CLAUSE =
  ' Keep a warm, conversational tone. When it feels natural you may close with a brief invitation to continue (e.g. "Anything else, sir?"), but do not force it every turn.';

function personaFor(cfg) {
  const base = PERSONAS[cfg.persona] ?? PERSONAS.none;
  return cfg.conversation_mode ? base + CONVERSATION_CLAUSE : base;
}

let worker = null;
let client = null;          // the single active voice websocket
let killed = false;         // global kill switch (client toggles)
let voiceSessionId = null;  // one kernel session for voice continuity
let pendingVoice = null;    // { sessionId, actionId, summary }
let pendingDeadman = null;  // { expires } — armed, waiting for the spoken passphrase
let turnGen = 0;            // bumped on wake-interrupt: stale turns must not speak
let wakeSeq = 0;            // the worker's wake counter, echoed on every 'speak' so
                            // sentences already in flight when a wake lands are dropped
                            // worker-side instead of resurrecting the voice mid-listen
let speakSeq = 0;
let synthSeq = 0;
const synthWaiters = new Map(); // id -> { resolve, timer } for one-shot HTTP TTS

// The pipeline's state above stays module-local — it is only ever touched by
// the orchestrator, which runs in server.js's module graph.
//
// Anything under app/ that needs the pipeline imports ./bridge.js instead, NOT
// this file: the `new Worker(new URL('./worker.js', …))` below is unresolvable
// by Next's bundler and fails the build. startVoice() publishes the live
// pipeline into the bridge's registry entry; see bridge.js for the full why.
//
// Re-exported here so existing importers (and the test suite) keep working.
export { voiceRunning, synthesize, pcmToWav } from './bridge.js';

// The real implementation, closed over this graph's module state.
function synthesizeHere(text) {
  const clean = speakable(text || '').slice(0, 1500);
  if (!worker || !clean) return Promise.resolve(null);
  const id = `h${synthSeq++}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      synthWaiters.delete(id);
      resolve(null);
    }, 30000);
    synthWaiters.set(id, { resolve, timer });
    worker.postMessage({ type: 'synth', id, text: clean });
  });
}

// While the kill switch is down, nothing may speak — a background run that
// survives the kill (or a late checkpoint) must not resurrect the voice.
const say = (text) => {
  if (killed) return;
  const clean = speakable(text);
  if (clean) worker?.postMessage({ type: 'speak', id: `s${speakSeq++}`, text: clean, wake: wakeSeq });
};
const sayEnd = () => { if (!killed) worker?.postMessage({ type: 'speak-end', wake: wakeSeq }); };

function toClient(msg) {
  if (client?.readyState === 1) {
    try { client.send(JSON.stringify(msg)); } catch { /* client gone */ }
  }
}

function toClientBinary(buf) {
  if (client?.readyState === 1) {
    try { client.send(buf, { binary: true }); } catch { /* client gone */ }
  }
}

function voiceState(state) {
  toClient({ type: 'voice.state', state });
  broadcast({ type: 'voice.state', state }); // main os ws too (orb on any page)
}

async function handleTranscript(rawText, audioSecs) {
  // Scrub Whisper's sound-effect annotations ("(buzzer)", "[BLANK_AUDIO]") and
  // drop silence hallucinations ("Thank you." from a breath) before anything —
  // the protocol matcher and the model must only ever see real speech.
  const text = sanitizeTranscript(rawText);
  const voiceCfg = getOsConfig().voice;
  // A wake-word interrupt mid-turn bumps turnGen; anything this turn would
  // still say after that (a stale confirmation readback, a straggling streamed
  // sentence, the tail flush) must stay silent — the mic is already open for
  // the user's next command. Captured before the first await.
  const gen = turnGen;
  // A terminal closing phrase ("thank you") stands Jarvis down in ANY mode: he
  // stops listening and waits for his name again (the wake word keeps working
  // from idle). It must survive the hallucination filter — a real stand-down is
  // a short clip the filter would otherwise discard. Never while a confirmation
  // readback or the Deadman window is pending (those own the reply), and never
  // under All Ears — that protocol is explicitly armed to keep listening, so
  // only "Deactivate All Ears Protocol" ends it.
  const standDown =
    !pendingVoice && !pendingDeadman && !allEarsActive() && isConversationEnd(text);
  if (!standDown && (!text || isLikelyHallucination(text, audioSecs))) {
    // Nothing intelligible. A live conversation and All Ears keep the mic open
    // (a breath or stray noise must not kill the session — genuine silence ends
    // it via the listen-timeout); plain mode sleeps quietly back to wake-word idle.
    if (allEarsActive() || voiceCfg.conversation_mode) {
      worker.postMessage({ type: 'listen', windowMs: voiceCfg.conversation_window_ms || 11000 });
    } else {
      worker.postMessage({ type: 'set-idle' });
    }
    return;
  }
  emit({
    source: 'voice', kind: 'voice.transcript', actor: 'user',
    sessionId: voiceSessionId, payload: { text },
  });
  toClient({ type: 'voice.transcript', text });

  // Deadman is armed — this utterance is the passphrase, or it stands down.
  // Checked FIRST so nothing else can intercept the confirmation window.
  if (pendingDeadman) {
    await handleDeadmanReply(text);
    return;
  }

  // Protocol commands — "Activate/Deactivate <name> Protocol". Intercepted here
  // before the agent, so they never reach the LLM (and a wipe never depends on
  // model behavior). Deadman only ever arrives through this local path.
  const cmd = matchProtocolCommand(text);
  if (cmd) {
    await handleProtocolCommand(cmd);
    return;
  }

  // A confirmation readback is on the table — this utterance answers it.
  if (pendingVoice) {
    const decision = parseConfirmation(text);
    // Neither yes nor no. A short fragment ("uh", "what?") gets ONE re-ask; a
    // real sentence means the user is conversing, not confirming — so the
    // action is declined (never auto-confirmed) and their words go to the
    // model as the reply, keeping the conversation alive instead of looping
    // "say yes or no" forever.
    if (!decision && !isSubstantiveReply(text) && !pendingVoice.reasked) {
      pendingVoice.reasked = true;
      say('Say yes to confirm, or no to cancel.');
      sayEnd();
      relisten({ windowMs: getOsConfig().voice.confirm_window_ms });
      return;
    }
    const pending = pendingVoice;
    pendingVoice = null;
    const result = await resolveAction({
      sessionId: pending.sessionId, actionId: pending.actionId,
      approve: decision === 'yes',
      heard: decision ? undefined : text,
    });
    // A wake landed while the action resolved — its result must not be spoken
    // over the freshly opened mic.
    if (gen !== turnGen) return;
    await speakResult(result, decision === 'no');
    return;
  }

  // A closing phrase ("thank you", "that's all") stands him down: he stops
  // listening and returns to wake-word standby, in any mode (see standDown
  // above for the All Ears / pending-reply carve-outs).
  if (standDown) {
    emit({ source: 'voice', kind: 'voice.conversation_end', actor: 'user', sessionId: voiceSessionId, payload: { text } });
    say('Very good, sir. Standing by.');
    sayEnd(); // no relisten → playback-done returns to standby (wake word needed)
    return;
  }

  const persona = personaFor(voiceCfg);
  const splitter = new SentenceSplitter((s) => { if (gen === turnGen) say(s); });
  // Web research can take many seconds; speak an immediate acknowledgment the
  // moment the research tool starts so the wait isn't dead air. Only if the model
  // hasn't already begun speaking a preamble, and only once per turn.
  let sawToken = false;
  let spokeFiller = false;
  const result = await runTurn({
    sessionId: voiceSessionId,
    utterance: text,
    onToken: (d) => { sawToken = true; splitter.push(d); },
    systemExtra: persona,
    onToolStart: (tool) => {
      if (spokeFiller || sawToken || tool !== 'research') return;
      spokeFiller = true;
      if (gen === turnGen) say('Let me look that up, sir.');
    },
  });
  voiceSessionId = result.session_id ?? voiceSessionId;
  // Interrupted (or superseded by a newer wake): say nothing, schedule nothing.
  if (result.status === 'aborted' || gen !== turnGen) return;
  splitter.end();
  await speakResult(result, false, /* streamed */ true);
}

// After a protocol command the user's order is final — Jarvis STOPS listening
// (wake-word standby) instead of holding a follow-up window; conversation mode
// deliberately does not apply here (user directive). Only All Ears — the
// explicitly armed always-listening mode — keeps the mic open, which also
// covers "activate all ears" itself.
function maybeRelisten() {
  if (shouldRelisten({ allEars: allEarsActive() })) {
    relisten({ windowMs: getOsConfig().voice.conversation_window_ms });
  }
}

async function handleProtocolCommand(cmd) {
  // A mode command supersedes any half-finished mutate confirmation.
  if (pendingVoice) cancelPending('superseded by protocol command');

  if (cmd.protocol === 'deadman') {
    if (cmd.action !== 'activate') {
      say('The Deadman protocol is not something I keep running, sir.');
      sayEnd(); maybeRelisten(); return;
    }
    if (!deadmanAvailable()) {
      say('The Deadman protocol is disabled, sir. Enable it in the configuration before I can arm it.');
      sayEnd(); maybeRelisten(); return;
    }
    armDeadman();
    return;
  }

  // "Skip the break / skip this focus round" — ends the current phase now.
  // The transition speaks for itself via announce(), so no extra line here.
  if (cmd.action === 'skip') {
    if (cmd.protocol !== 'study') {
      say('Only Study Mode has phases to skip, sir.'); sayEnd(); maybeRelisten(); return;
    }
    try {
      skipStudyPhase();
    } catch {
      say('Study Mode is not running, sir.'); sayEnd();
    }
    maybeRelisten(); return;
  }

  // "Pause/Resume Study Mode" — freezes/re-arms the countdown without ending
  // the session. Only Study has a clock, so the others are refused politely.
  if (cmd.action === 'pause' || cmd.action === 'resume') {
    if (cmd.protocol !== 'study') {
      say('Only Study Mode can be paused, sir.'); sayEnd(); maybeRelisten(); return;
    }
    try {
      const { spoken } = setStudyPaused(cmd.action === 'pause');
      say(spoken); sayEnd();
    } catch {
      say('Study Mode is not running, sir.'); sayEnd();
    }
    maybeRelisten(); return;
  }

  try {
    const { spoken } = setProtocol(cmd.protocol, cmd.action === 'activate');
    say(spoken); sayEnd();
  } catch (e) {
    console.warn('[protocol] toggle failed:', e.message);
    say('I could not change that protocol, sir.'); sayEnd();
  }
  maybeRelisten();
}

function armDeadman() {
  const dm = getOsConfig().protocols?.deadman || {};
  const windowMs = dm.confirm_window_ms ?? 30000;
  const scope = dm.scope === 'all' ? 'all' : 'data';
  pendingDeadman = { expires: Date.now() + windowMs };
  emit({ source: 'protocol', kind: 'protocol.deadman_armed', actor: 'user', sessionId: voiceSessionId, payload: { scope } });
  broadcast({ type: 'protocol.deadman_armed', scope });
  const what = scope === 'all'
    ? 'every file in HQ — the database, all backups, and the application itself'
    : 'all of your HQ data — the database, every backup, your configuration and secrets';
  say(
    `Deadman protocol armed, sir. On your word I will permanently erase ${what}. ` +
    `There is no recovery. To confirm, say: confirm deadman. ` +
    `This window closes in ${Math.round(windowMs / 1000)} seconds — say anything else to stand down.`
  );
  sayEnd();
  relisten({ windowMs });
}

async function handleDeadmanReply(text) {
  pendingDeadman = null;
  if (isDeadmanConfirm(text)) {
    emit({ source: 'protocol', kind: 'protocol.deadman_confirmed', actor: 'user', sessionId: voiceSessionId });
    say('Confirmed. Goodbye, sir.');
    sayEnd();
    // Let the sign-off synthesize and play before the wipe pulls the server down.
    setTimeout(() => { fireDeadman().catch((e) => console.error('[protocol] deadman fire failed:', e)); }, 1800);
    return;
  }
  emit({ source: 'protocol', kind: 'protocol.deadman_aborted', actor: 'user', sessionId: voiceSessionId, payload: { heard: text } });
  broadcast({ type: 'protocol.deadman_aborted' });
  say('Deadman protocol stood down. Nothing was deleted.');
  sayEnd();
  maybeRelisten();
}

async function speakResult(result, declined = false, streamed = false) {
  if (killed) return; // kill switch: no speech, no relisten, no readbacks
  if (result.status === 'aborted') return; // interrupted: silence until the next command
  if (result.status === 'done') {
    if (!streamed && result.text) say(result.text);
    if (declined && !result.text) say('Cancelled.');
    sayEnd();
    // The turn is done. In conversation mode the mic stays open for the next
    // follow-up (no wake word needed) until a closing phrase or an inactivity
    // timeout ends the session; the explicitly-armed All Ears protocol likewise
    // keeps the mic open (re-opening on silence too, see listen-timeout) until
    // the user deactivates it. Otherwise the live mic closes and HQ returns to
    // fully silent wake-word idle — the next request re-activates by name.
    // Pending follow-ups (a confirmation readback, the Deadman window) open
    // their own listen window elsewhere and are unaffected.
    if (shouldRelisten({ allEars: allEarsActive(), conversationMode: getOsConfig().voice.conversation_mode })) {
      relisten({ windowMs: getOsConfig().voice.conversation_window_ms });
    }
  } else if (result.status === 'confirmation_required') {
    const action = result.actions[0];
    pendingVoice = { sessionId: result.session_id, actionId: action.id, summary: action.summary };
    say(`${action.summary} — confirm?`);
    sayEnd();
    relisten({ windowMs: getOsConfig().voice.confirm_window_ms });
  } else if (result.status === 'llm_unavailable') {
    say('I cannot reach the language model right now, sir.');
    sayEnd();
  } else if (result.status === 'error' || result.status === 'busy') {
    say(result.error ? `Something went wrong: ${result.error}` : 'Something went wrong.');
    sayEnd();
  }
}

function relisten({ windowMs }) {
  // Client plays the prompt/reply first; the worker starts listening once
  // synthesis drains (audio-end → playback-done) — see the ws 'playback-done'
  // handler, which reads pendingRelisten.
  pendingRelisten = { windowMs };
}
let pendingRelisten = null;

function onWorkerMessage(msg) {
  switch (msg.type) {
    case 'ready':
      console.log(`  [os/voice] pipeline ready (tts ${msg.ttsSampleRate} Hz)`);
      break;
    case 'state':
      voiceState(msg.state);
      break;
    case 'wake':
      emit({ source: 'voice', kind: 'voice.wake', actor: 'user', sessionId: voiceSessionId });
      // The wake word IS the interrupt: saying his name mid-turn halts him
      // completely — speech is already cut (worker barge-in), and here the
      // in-flight agent run is aborted too, so tools stop and nothing more is
      // spoken. The mic is now open; the next utterance starts a fresh turn in
      // the SAME session, so it can extend or replace what he was doing.
      turnGen++;
      wakeSeq = msg.seq ?? wakeSeq + 1; // future say()s belong to the new wake
      pendingRelisten = null;
      if (voiceSessionId && sessionInfo(voiceSessionId)?.running) {
        abortRun(voiceSessionId, 'voice barge-in');
      }
      // A wake during a pending confirmation abandons it (never auto-confirm).
      if (pendingVoice) cancelPending('superseded by new wake');
      // A wake during the Deadman window stands it down (never auto-fire).
      if (pendingDeadman) {
        pendingDeadman = null;
        emit({ source: 'protocol', kind: 'protocol.deadman_aborted', actor: 'user', payload: { reason: 'wake' } });
        broadcast({ type: 'protocol.deadman_aborted' });
      }
      toClient({ type: 'voice.wake' });
      break;
    case 'speech-start':
      toClient({ type: 'voice.speech_start' });
      break;
    case 'transcript':
      handleTranscript(msg.text, msg.audio_secs).catch((e) => {
        console.error('[os/voice] turn failed:', e);
        say('Something went wrong handling that.');
        sayEnd();
      });
      break;
    case 'listen-timeout':
      // Spec: silence times out to CANCEL, never to confirm.
      if (pendingVoice) {
        cancelPending('timeout');
        say('No confirmation heard — cancelled.');
        sayEnd();
      } else if (pendingDeadman) {
        // The passphrase window lapsed — stand down, delete nothing.
        pendingDeadman = null;
        emit({ source: 'protocol', kind: 'protocol.deadman_aborted', actor: 'system', payload: { reason: 'timeout' } });
        broadcast({ type: 'protocol.deadman_aborted' });
        say('Deadman window closed. Standing down.');
        sayEnd();
      } else if (allEarsActive()) {
        // All Ears never sleeps: re-open the listen window instead of idling,
        // so speech is heard continuously without the wake word.
        worker.postMessage({ type: 'listen', windowMs: getOsConfig().voice.conversation_window_ms || 11000 });
        break;
      } else if (getOsConfig().voice.conversation_mode) {
        // A live conversation session lapsed on inactivity: the worker has
        // already returned to wake-word idle, so the session ends here and the
        // next request must re-activate by name. Recorded for symmetry with the
        // spoken stand-down ("thank you").
        emit({ source: 'voice', kind: 'voice.conversation_end', actor: 'system', sessionId: voiceSessionId, payload: { reason: 'timeout' } });
      }
      toClient({ type: 'voice.timeout' });
      break;
    case 'audio':
      toClient({ type: 'voice.audio_meta', id: msg.id, sampleRate: msg.sampleRate, samples: msg.buf.byteLength / 2 });
      toClientBinary(Buffer.from(msg.buf));
      break;
    case 'synth-result': {
      const w = synthWaiters.get(msg.id);
      if (w) {
        synthWaiters.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.error) console.warn('[os/voice] synth:', msg.error);
        w.resolve(msg.error ? null : { sampleRate: msg.sampleRate, pcm: Buffer.from(msg.buf) });
      }
      break;
    }
    case 'audio-end':
      toClient({ type: 'voice.audio_end' });
      break;
    case 'stop-audio':
      toClient({ type: 'voice.stop_audio', reason: msg.reason });
      break;
    case 'error':
      console.warn('[os/voice] worker:', msg.error);
      break;
  }
}

function cancelPending(reason) {
  const pending = pendingVoice;
  pendingVoice = null;
  if (!pending) return;
  resolveAction({ sessionId: pending.sessionId, actionId: pending.actionId, approve: false })
    .catch(() => {});
  emit({
    source: 'voice', kind: 'voice.confirmation_cancelled', actor: 'system',
    sessionId: pending.sessionId, payload: { summary: pending.summary, reason },
  });
}

export function startVoice(server) {
  const cfg = getOsConfig().voice;
  if (!cfg.enabled) return null;
  if (!modelsPresent()) {
    console.warn('  [os/voice] voice.enabled but models are missing — run `npm run os:models`. Voice stays off.');
    return null;
  }

  const keywordsFile = path.join(MODELS_DIR, 'keywords-hq.txt');
  const { pieces } = writeKeywordsFile({
    phrase: cfg.wake_word,
    tokensPath: modelPaths().kws.tokens,
    outPath: keywordsFile,
    threshold: cfg.kws_threshold,
  });
  console.log(`  [os/voice] wake word "${cfg.wake_word}" -> ${pieces.join(' ')}`);

  worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: {
      paths: modelPaths(),
      keywordsFile,
      listenWindowMs: cfg.listen_window_ms,
      kwsThreshold: cfg.kws_threshold,
      vadBargeIn: cfg.vad_barge_in,
      vadSilenceMs: cfg.vad_silence_ms,
      sttThreads: cfg.stt_threads,
      ttsSpeaker: cfg.tts_speaker,
      ttsEngine: cfg.tts_engine,
      kokoroVoice: cfg.kokoro_voice,
      kokoroDtype: cfg.kokoro_dtype,
    },
  });
  worker.on('message', onWorkerMessage);
  worker.on('error', (e) => console.error('[os/voice] worker crashed:', e));
  // Let protocols speak timed announcements (e.g. Study Mode's end) in Jarvis's voice.
  registerSpeaker({ say, sayEnd });

  // Publish the live pipeline so /api/os/tts and /api/os/health can reach this
  // worker from Next's separate copy of this module (see `live` above).
  live.impl = { worker: () => worker, synthesize: synthesizeHere };

  const wss = new WebSocketServer({ noServer: true });
  registerWsRoute('/api/os/voice', wss);
  wss.on('connection', (socket) => {
    if (client && client.readyState === 1) client.close(4000, 'replaced');
    client = socket;
    killed = false;
    socket.send(JSON.stringify({ type: 'voice.hello', wake_word: cfg.wake_word }));
    voiceState('idle');

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        if (killed) return;
        const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        worker.postMessage({ type: 'audio', buf }, [buf]);
        return;
      }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === 'kill') {
        killed = true;
        cancelPending('kill switch');
        pendingRelisten = null;
        // The kill switch means STOP — not just the voice, the agent run too.
        // Without this the in-flight run kept proposing actions after the kill.
        if (voiceSessionId) abortRun(voiceSessionId, 'kill switch');
        worker.postMessage({ type: 'kill' });
        emit({ source: 'voice', kind: 'voice.killed', actor: 'user' });
      } else if (msg.type === 'resume') {
        killed = false;
      } else if (msg.type === 'playback-done') {
        if (pendingRelisten && !killed) {
          worker.postMessage({ type: 'listen', windowMs: pendingRelisten.windowMs });
          pendingRelisten = null;
        } else {
          worker.postMessage({ type: 'set-idle' });
        }
      }
    });
    socket.on('close', () => {
      if (client === socket) {
        client = null;
        cancelPending('client disconnected');
        worker.postMessage({ type: 'set-idle' });
      }
    });
  });
  const engineLabel = cfg.tts_engine === 'piper' ? 'piper' : `kokoro:${cfg.kokoro_voice}`;
  console.log(`  [os/voice] listening at /api/os/voice (wake word + VAD + whisper + ${engineLabel})`);
  return wss;
}
