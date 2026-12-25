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
import { SentenceSplitter, speakable, parseConfirmation, isConversationEnd, isSubstantiveReply, shouldRelisten, endsWithQuestion, sanitizeTranscript, isLikelyHallucination, stripWakeWord, splitLongFirstSentence } from './sentences.js';
import { runTurn, resolveAction, abortRun, sessionInfo, prewarmSession } from '../agent/kernel.js';
import { closeWarmSession } from '../llm/client.js';
import { startTrace } from '../trace.js';
import { emit } from '../events.js';
import { broadcast, registerWsRoute } from '../ws.js';
import { live } from './bridge.js';
import { isLocked, onLock, touchActivity } from '../lock.js';
import {
  matchProtocolCommand, isDeadmanConfirm, setProtocol, setStudyPaused, skipStudyPhase,
  fireDeadman, deadmanAvailable, allEarsActive, registerSpeaker,
} from '../protocols.js';
const PERSONAS = {
  spidey:
    'Voice mode: your reply will be spoken aloud. Keep it to one to three short, natural sentences — no markdown, no lists, no URLs, round numbers sensibly. ' +
    'Persona: you are Spidey, HQ\'s AI — composed, precise, dryly witty, quietly anticipating needs. If asked your name, it is Spidey. Address the user as "sir" at most once per reply, where it lands naturally. ' +
    'When an answer comes from a lookup, name the source out loud in a few words (e.g., "per Reuters") so its origin is clear. Never state a fact you are unsure of as certain — say plainly when you are not sure.',
  none:
    'Voice mode: your reply will be spoken aloud. Keep it to one to three short, natural sentences — no markdown, no lists, no URLs. ' +
    'When an answer comes from a lookup, name the source in a few words. Never state a fact you are unsure of as certain.',
};
PERSONAS.ice = PERSONAS.spidey; // legacy config values keep working
PERSONAS.jarvis = PERSONAS.spidey;

// Spoken when a listen window lapses in silence AFTER a real exchange on this
// wake — typically Spidey has just asked "want me to go deeper on any of those?"
// and heard nothing back. Without it he simply switches off mid-conversation
// with no sign he has gone, which reads as him ignoring the question.
// "Where we left off" is literally true: a stand-down does not clear
// voiceSessionId, so the next wake resumes the SAME kernel session and he can
// carry on with the last subject — or take something new.
export const NO_REPLY_STAND_DOWN =
  "I didn't hear anything, sir. Just say my name and we can pick up where we left off, or start something new.";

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
let heardSinceWake = false; // a transcript was dispatched since the last wake —
                            // i.e. she and the user have actually exchanged
                            // something, so silence now deserves a spoken exit
let followUps = 0;          // question-triggered follow-up windows spent this wake
// Cascade breaker for those windows, the plain-mode sibling of
// conversation_max_turns: he can hold the mic open for his own questions a few
// times per wake, never indefinitely. Saying his name refills it.
const FOLLOW_UP_CAP = 3;
let turnGen = 0;            // bumped on wake-interrupt: stale turns must not speak
let wakeSeq = 0;            // the worker's wake counter, echoed on every 'speak' so
                            // sentences already in flight when a wake lands are dropped
                            // worker-side instead of resurrecting the voice mid-listen
let speakSeq = 0;
let synthSeq = 0;
const synthWaiters = new Map(); // id -> { resolve, timer } for one-shot HTTP TTS
// The latency trace for the turn in flight (backend/os/trace.js). It outlives
// handleTranscript on purpose: synthesis and playback timings arrive as worker
// and client messages AFTER the agent run has already returned, and they are
// the legs the user actually waits through.
let trace = null;
let spokenSentences = 0;
let spokeAudio = false;
// Conversation-cascade breaker. One FALSE wake near a TV/video used to become
// hours of turns: reply → conversation-mode relisten → ambient speech becomes
// the next "command" → reply → … (the 2026-08-08 event log shows exactly this,
// clusters of a turn every ~10s answering a hiking vlog). Conversation mode now
// allows at most voice.conversation_max_turns consecutive turns per wake; the
// user saying her name (any wake) resets the budget, so a real conversation
// just needs the name again occasionally. All Ears — explicitly armed — is
// exempt, as is a pending confirmation/Deadman window (they relisten directly).
let convTurns = 0;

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
  if (!clean) return;
  const id = `s${speakSeq++}`;
  spokenSentences += 1;
  // The first sentence handed to the synthesizer is the moment the reply COULD
  // start being spoken; everything before it is the latency the user sits in.
  if (spokenSentences === 1) trace?.mark('speech.first_sentence', { id, chars: clean.length });
  trace?.mark('speech.queued', { id, n: spokenSentences, chars: clean.length });
  worker?.postMessage({ type: 'speak', id, text: clean, wake: wakeSeq });
};
const sayEnd = () => {
  if (killed) return;
  trace?.mark('speech.queued_end', { sentences: spokenSentences });
  worker?.postMessage({ type: 'speak-end', wake: wakeSeq });
};

/** Close the turn's latency trace. Safe to call when there is none. */
function endTrace(status = 'ok', extra) {
  if (!trace) return;
  trace.finish({ status, ...(extra || {}) });
  trace = null;
}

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

async function handleTranscript(rawText, audioSecs, timings) {
  // A locked HQ does not answer. The mic is refused at connect time too (see
  // the ws handler), but the lock can also engage on the idle timer with the
  // socket already open — so every utterance re-checks rather than trusting a
  // decision made when the mic was armed.
  if (isLocked()) return standby('locked');
  // Talking to Spidey IS using HQ. Without this the idle timer only ever sees
  // clicks and keys, so a long spoken conversation would lock the screen out
  // from under an active user.
  touchActivity();
  const voiceCfg = getOsConfig().voice;
  // Scrub sound-effect annotations ("(buzzer)", "[BLANK_AUDIO]"), drop
  // silence hallucinations ("Thank you." from a breath), and strip a LEADING
  // wake word before anything — with pre-roll capture the name now rides in
  // front of commands ("Spidey, enter content mode protocol"), where it used
  // to break the protocol matcher's verb-first anchor and leak to the model.
  const text = stripWakeWord(sanitizeTranscript(rawText), voiceCfg.wake_word);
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
    if (allEarsActive() || (voiceCfg.conversation_mode && convTurns < (voiceCfg.conversation_max_turns ?? 6))) {
      worker.postMessage({ type: 'listen', windowMs: voiceCfg.conversation_window_ms || 11000 });
    } else {
      worker.postMessage({ type: 'set-idle' });
    }
    return;
  }
  // ---- latency trace starts here -------------------------------------------
  // Zeroed at the START OF SPEECH (from the worker), not at this line, so the
  // two legs that already happened — waiting out the VAD's trailing silence and
  // the STT decode — sit on the same timeline as everything that follows.
  endTrace('superseded'); // a previous turn that never reached playback
  spokenSentences = 0;
  spokeAudio = false;
  trace = startTrace({
    source: 'voice', sessionId: voiceSessionId,
    t0: timings?.speech_started_at,
  });
  if (timings) {
    const t0 = timings.speech_started_at;
    trace?.span('capture', {
      at_ms: 0,
      dur_ms: timings.endpoint_at - t0,
      detail: {
        audio_secs: timings.audio_secs ?? audioSecs,
        segments: timings.segments,
        // A fixed, config-tunable cost paid on EVERY turn: the VAD only calls
        // the utterance over after this much trailing silence.
        vad_silence_ms: timings.vad_silence_ms,
        note: 'speech start → VAD end-of-utterance (includes vad_silence_ms)',
      },
    });
    trace?.span('stt', {
      at_ms: timings.endpoint_at - t0,
      dur_ms: timings.stt_ms,
      detail: { engine: 'parakeet', audio_secs: timings.audio_secs ?? audioSecs },
    });
  }
  trace?.mark('transcript.received', { chars: text.length });

  emit({
    source: 'voice', kind: 'voice.transcript', actor: 'user',
    sessionId: voiceSessionId, payload: { text },
  });
  toClient({ type: 'voice.transcript', text });
  // A real exchange has happened on this wake. That is what earns the spoken
  // stand-down when a later listen window lapses in silence (see NO_REPLY_
  // STAND_DOWN): a wake that never produced a command still dies quietly.
  heardSinceWake = true;

  // Deadman is armed — this utterance is the passphrase, or it stands down.
  // Checked FIRST so nothing else can intercept the confirmation window.
  if (pendingDeadman) {
    trace?.mark('branch.deadman');
    await handleDeadmanReply(text);
    return;
  }

  // Protocol commands — "Activate/Deactivate <name> Protocol". Intercepted here
  // before the agent, so they never reach the LLM (and a wipe never depends on
  // model behavior). Deadman only ever arrives through this local path.
  const cmd = matchProtocolCommand(text);
  if (cmd) {
    // Local path: no model round trip at all. Worth seeing on the timeline —
    // these turns should be an order of magnitude faster than agent turns.
    trace?.mark('branch.protocol', { protocol: cmd.protocol, action: cmd.action });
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
    trace?.mark('branch.confirmation', { decision: decision ?? 'other' });
    const confirmSpan = trace?.begin('agent.resume', { after: 'confirmation' });
    const result = await resolveAction({
      sessionId: pending.sessionId, actionId: pending.actionId,
      approve: decision === 'yes',
      heard: decision ? undefined : text,
    });
    confirmSpan?.end({ status: result.status });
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
    trace?.mark('branch.stand_down');
    emit({ source: 'voice', kind: 'voice.conversation_end', actor: 'user', sessionId: voiceSessionId, payload: { text } });
    say('Very good, sir. Standing by.');
    sayEnd(); // no relisten → playback-done returns to standby (wake word needed)
    return;
  }

  const persona = personaFor(voiceCfg);
  // First sentence: an overlong opener is split at a clause boundary so the
  // first audio ships in about half the time — synthesis is per-chunk, and the
  // tail renders while the head is already playing (measured: a 109-char first
  // sentence cost 2.7s of silence; a ~60-char head costs roughly half).
  let openerSpoken = false;
  const speakSentence = (s) => {
    if (gen !== turnGen) return;
    if (!openerSpoken) {
      openerSpoken = true;
      for (const chunk of splitLongFirstSentence(s)) say(chunk);
      return;
    }
    say(s);
  };
  const splitter = new SentenceSplitter(speakSentence);
  // Web research can take many seconds; speak an immediate acknowledgment the
  // moment the research tool starts so the wait isn't dead air. Only if the model
  // hasn't already begun speaking a preamble, and only once per turn.
  let sawToken = false;
  let spokeFiller = false;
  trace?.note({ persona: voiceCfg.persona, conversation_mode: Boolean(voiceCfg.conversation_mode) });
  trace?.mark('agent.start');
  const result = await runTurn({
    sessionId: voiceSessionId,
    utterance: text,
    onToken: (d) => { sawToken = true; splitter.push(d); },
    systemExtra: persona,
    fast: true, // voice turn: low reasoning effort (config: agent.voice_effort)
    trace,
    onToolStart: (tool) => {
      if (spokeFiller || sawToken || tool !== 'research') return;
      spokeFiller = true;
      if (gen === turnGen) say('Let me look that up, sir.');
    },
  });
  voiceSessionId = result.session_id ?? voiceSessionId;
  trace?.mark('agent.done', { status: result.status });
  // Interrupted (or superseded by a newer wake): say nothing, schedule nothing.
  if (result.status === 'aborted' || gen !== turnGen) {
    endTrace('interrupted', { at: 'agent' });
    return;
  }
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
    const vc = getOsConfig().voice;
    if (shouldRelisten({ allEars: allEarsActive(), conversationMode: vc.conversation_mode })) {
      // Cascade breaker: each conversation-mode turn spends one unit of the
      // per-wake budget; when it runs out the session quietly returns to
      // wake-word idle instead of listening forever (see convTurns above).
      convTurns++;
      if (allEarsActive() || convTurns < (vc.conversation_max_turns ?? 6)) {
        relisten({ windowMs: vc.conversation_window_ms });
      } else {
        emit({
          source: 'voice', kind: 'voice.conversation_end', actor: 'system',
          sessionId: voiceSessionId, payload: { reason: 'turn_cap', turns: convTurns },
        });
      }
    } else if (endsWithQuestion(result.text) && followUps < FOLLOW_UP_CAP) {
      // Plain mode shuts the mic the instant a turn ends, which makes a reply
      // that ENDS IN A QUESTION rhetorical: she asks "want me to go deeper?"
      // to a microphone that is already closed, and the user has to say her
      // name again just to answer her. One bounded window fixes that without
      // switching conversation mode back on: it opens ONLY because she asked,
      // at most FOLLOW_UP_CAP times per wake, and it ends by SAYING so
      // (NO_REPLY_STAND_DOWN) rather than going quiet. The wake word is still
      // the only way in from cold — this never widens the idle state.
      followUps++;
      relisten({ windowMs: vc.follow_up_window_ms ?? 15000 });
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
      // Warm the worker's synthesis cache with the stock lines spoken verbatim
      // (stand-down, confirmation prompts, error lines) so they play instantly.
      // Keyed on exact speakable() text — keep in sync with the say() calls.
      worker?.postMessage({
        type: 'precache',
        texts: [
          'Very good, sir. Standing by.',
          'Say yes to confirm, or no to cancel.',
          'Let me look that up, sir.',
          'No confirmation heard — cancelled.',
          NO_REPLY_STAND_DOWN,
          'Cancelled.',
          'I cannot reach the language model right now, sir.',
          'Something went wrong.',
          'Something went wrong handling that.',
        ],
      });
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
      convTurns = 0; // a real wake refills the conversation-mode turn budget
      followUps = 0; // …and the follow-up-window budget
      heardSinceWake = false; // nothing exchanged on THIS wake yet
      pendingRelisten = null;
      // Barge-in ends the turn in flight: its trace closes here so the numbers
      // reflect what actually ran, not a turn that was cut off.
      endTrace('interrupted', { at: 'wake' });
      if (voiceSessionId && sessionInfo(voiceSessionId)?.running) {
        abortRun(voiceSessionId, 'voice barge-in');
      }
      // Boot the warm SDK child NOW, while the user is still speaking the
      // command that follows the wake word — the ~2s spawn overlaps the
      // utterance instead of being paid at the next turn's start. Two cases
      // land here: a barge-in (abortRun above just tore the child down) and a
      // plain wake from idle.
      //
      // This used to be guarded on `voiceSessionId` being set, which meant the
      // FIRST wake of every session — with no session id yet — skipped the
      // prewarm entirely and paid full cold sdk.startup on the one turn the
      // user is most likely waiting on. MEASURED over 71 traced turns: cold
      // 1841-2520ms vs warm 52-330ms to first token. prewarmSession now creates
      // the session when there is none and hands back its id, so the first
      // utterance of a session takes the warm path like every other.
      voiceSessionId = prewarmSession(voiceSessionId, { fast: true });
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
    case 'wake-rejected':
      // A KWS hit failed two-stage verification (voice.wake_verify): almost
      // certainly an ice-like sound in ambient speech, not the name. Count-only
      // by design — the transcript never leaves the worker (privacy contract).
      emit({
        source: 'voice', kind: 'voice.wake_rejected', actor: 'system',
        sessionId: voiceSessionId, payload: { detector: msg.detector || 'kws' },
      });
      break;
    case 'speech-start':
      toClient({ type: 'voice.speech_start' });
      break;
    case 'transcript':
      handleTranscript(msg.text, msg.audio_secs, msg.timings).catch((e) => {
        console.error('[os/voice] turn failed:', e);
        trace?.mark('turn.failed', { error: e.message });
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
      } else if (heardSinceWake) {
        // She has already spoken with the user on this wake — usually she ended
        // her reply with a question — and the window has now lapsed unanswered.
        // Say so before going quiet: switching off mid-conversation in silence
        // is indistinguishable from ignoring the user. A wake that never
        // produced a command falls through instead and still ends silently,
        // which is what keeps a stray wake from talking to an empty room.
        say(NO_REPLY_STAND_DOWN);
        sayEnd();
        emit({
          source: 'voice', kind: 'voice.conversation_end', actor: 'system',
          sessionId: voiceSessionId, payload: { reason: 'no_reply' },
        });
      } else if (getOsConfig().voice.conversation_mode) {
        // A live conversation session lapsed on inactivity: the worker has
        // already returned to wake-word idle, so the session ends here and the
        // next request must re-activate by name. Recorded for symmetry with the
        // spoken stand-down ("thank you").
        emit({ source: 'voice', kind: 'voice.conversation_end', actor: 'system', sessionId: voiceSessionId, payload: { reason: 'timeout' } });
      }
      // Whatever happened, this wake is over — the next one starts fresh.
      heardSinceWake = false;
      followUps = 0;
      toClient({ type: 'voice.timeout' });
      break;
    case 'audio': {
      // Synthesis of one sentence finished and the PCM is on its way to the
      // browser. The first of these is the moment HQ actually starts talking —
      // the number that decides whether voice mode feels fast.
      if (msg.timings) {
        const t = msg.timings;
        trace?.span(`tts:${msg.id}`, {
          at_ms: (trace.at?.() ?? 0) - t.synth_ms,
          dur_ms: t.synth_ms,
          detail: {
            chars: t.chars, audio_ms: t.audio_ms, queued_ms: t.queued_ms,
            realtime_x: t.audio_ms ? Math.round((t.audio_ms / Math.max(1, t.synth_ms)) * 100) / 100 : null,
          },
        });
      }
      trace?.mark(spokeAudio ? 'audio.chunk' : 'audio.first', { id: msg.id });
      spokeAudio = true;
      toClient({ type: 'voice.audio_meta', id: msg.id, sampleRate: msg.sampleRate, samples: msg.buf.byteLength / 2 });
      toClientBinary(Buffer.from(msg.buf));
      break;
    }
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
      // All synthesis has drained. What remains is only the browser playing out
      // the audio it already holds, which 'playback-done' closes.
      trace?.mark('speech.synth_drained');
      toClient({ type: 'voice.audio_end' });
      break;
    case 'stop-audio':
      trace?.mark('speech.stopped', { reason: msg.reason });
      toClient({ type: 'voice.stop_audio', reason: msg.reason });
      break;
    case 'error':
      console.warn('[os/voice] worker:', msg.error);
      break;
  }
}

/** The question is over and the mic with it: the standby button, a lock. */
function standby(reason) {
  cancelPending(reason);
  pendingRelisten = null;
  worker.postMessage({ type: 'set-idle' });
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
  const os = getOsConfig();
  const cfg = os.voice;
  // Lite mode ([agent] enabled = false) turns the whole AI off, and voice is
  // only ever a way to reach the agent — starting the listener would burn a
  // worker thread and ~550 MB of models to reach something that refuses.
  if (os.agent.enabled === false) {
    if (cfg.enabled) console.warn('  [os/voice] voice.enabled but the AI is off ([agent] enabled = false) — voice stays off.');
    return null;
  }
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
      wakeWord: cfg.wake_word,
      wakePrerollMs: cfg.wake_preroll_ms,
      wakeSttVerify: cfg.wake_stt_verify !== false,
      wakeVerify: cfg.wake_verify !== false,
    },
  });
  worker.on('message', onWorkerMessage);
  worker.on('error', (e) => console.error('[os/voice] worker crashed:', e));
  // Let protocols speak timed announcements (e.g. Study Mode's end) in Jarvis's voice.
  registerSpeaker({ say, sayEnd });

  // Publish the live pipeline so /api/os/tts and /api/os/health can reach this
  // worker from Next's separate copy of this module (see `live` above).
  live.impl = { worker: () => worker, synthesize: synthesizeHere };
  // Behind the lock no microphone and no voice. The page takes the mic up again
  // when HQ opens (its 'hq:unlocked' listener).
  onLock.add(() => { standby('locked'); client?.close(4003, 'locked'); });

  const wss = new WebSocketServer({ noServer: true });
  registerWsRoute('/api/os/voice', wss);
  wss.on('connection', (socket) => {
    // Refuse the mic outright while locked. Arming a microphone behind a lock
    // screen is the kind of thing a lock is supposed to prevent, and closing
    // here means no audio is ever read, not merely ignored.
    if (isLocked()) {
      try { socket.close(4003, 'locked'); } catch { /* already gone */ }
      return;
    }
    if (client && client.readyState === 1) client.close(4000, 'replaced');
    client = socket;
    killed = false;
    socket.send(JSON.stringify({ type: 'voice.hello', wake_word: cfg.wake_word }));
    voiceState('idle');

    // Arming the mic is a statement of intent, so start the ~2s SDK child boot
    // here rather than at the wake word. The wake handler prewarms too, but the
    // window it gets — the user speaking one command, then vad_silence_ms, then
    // ~56ms of STT — is only ~1.5-2.5s, which is a coin flip against a
    // 1841-2520ms spawn. Booting at connect makes the session's FIRST turn
    // reliably warm rather than probably warm. Idle children close themselves
    // after agent.warm_idle_ms, so an armed-but-silent mic costs one process
    // for at most that long.
    voiceSessionId = prewarmSession(voiceSessionId, { fast: true });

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
        endTrace('killed');
        emit({ source: 'voice', kind: 'voice.killed', actor: 'user' });
      } else if (msg.type === 'resume') {
        killed = false;
      } else if (msg.type === 'wake') {
        // Spider-emblem push-to-talk: open the mic NOW, no wake word needed.
        // Routed through the worker's normal wake path so the orchestrator's
        // interrupt handling (abort run, drop pending confirmation) applies.
        if (!killed) worker.postMessage({ type: 'manual-wake' });
      } else if (msg.type === 'standby') {
        // Emblem clicked while listening: never mind — back to wake-word
        // standby. A pending confirmation is cancelled (never auto-confirmed).
        if (!killed) standby('standby');
      } else if (msg.type === 'playback-done') {
        // The browser finished playing the reply — the true end of the turn,
        // and the last leg the server cannot measure any other way.
        if (trace) {
          trace.mark('playback.done');
          endTrace('ok');
        }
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
        // The mic is gone; free the warm Agent SDK child rather than leave it
        // spawned. The next session reboots it on its first turn (the idle timer
        // is only a backstop for a client that vanishes without this close).
        if (voiceSessionId) closeWarmSession(voiceSessionId);
        worker.postMessage({ type: 'set-idle' });
      }
    });
  });
  const engineLabel = cfg.tts_engine === 'piper' ? 'piper' : `kokoro:${cfg.kokoro_voice}`;
  console.log(`  [os/voice] listening at /api/os/voice (wake word + VAD + parakeet + ${engineLabel})`);
  return wss;
}
