'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import './voiceorb.css';
// holoRenderer pulls in three.js (~500KB) — dynamically imported below so it
// lands in its own chunk and never blocks first paint. The orb only appears
// once /os/health resolves (voice on), which is after paint anyway.

// The HQ/OS voice orb — persistent, bottom-right, on every page. Rendered as
// a floating mini Jarvis head (same renderer as /jarvis, mini mode) that
// tracks the cursor. Click to arm the mic, click again = kill switch; he
// glows while listening and his mouth moves with the voice. States: off ·
// connecting · idle (armed, waiting for the wake word) · listening ·
// thinking · speaking. Audio: 16k PCM out over /api/os/voice, TTS PCM back
// in; barge-in stop cuts playback instantly. Every failure surfaces in a
// visible bubble — never tooltip-only.

const FRAME = 1280; // 80ms @ 16k

const WORKLET = `
class PcmDown extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.t = 0; this.out = []; this.prev = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      // fractional-step linear resample to 16k
      while (this.t < 1) {
        const s = this.prev * (1 - this.t) + ch[i] * this.t;
        this.out.push(s);
        this.t += this.ratio;
      }
      this.t -= 1;
      this.prev = ch[i];
    }
    while (this.out.length >= ${FRAME}) {
      const frame = this.out.splice(0, ${FRAME});
      const i16 = new Int16Array(${FRAME});
      for (let j = 0; j < ${FRAME}; j++) {
        const v = Math.max(-1, Math.min(1, frame[j]));
        i16[j] = v < 0 ? v * 32768 : v * 32767;
      }
      this.port.postMessage(i16.buffer, [i16.buffer]);
    }
    return true;
  }
}
registerProcessor('hq-pcm-down', PcmDown);
`;

const STATE_TIP = {
  off: 'Voice off — click to arm the mic',
  connecting: 'Connecting…',
  idle: (w) => `Mic live — say “${w}” (click to kill)`,
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Speaking — say the wake word to interrupt',
};

function micErrorText(e) {
  if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
    return 'Microphone blocked — allow mic access for HQ in your browser/OS settings.';
  }
  if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError') {
    return 'No microphone found — plug one in and try again.';
  }
  if (e.name === 'NotReadableError') {
    return 'Microphone is busy in another app.';
  }
  return `Mic error: ${e.message}`;
}

// Hands-free preference: when on, the mic auto-arms on load so Jarvis is
// always listening for his name — no click needed. Default ON (the user asked
// for it). Persisted in localStorage; a Settings toggle flips it live via the
// 'hq-handsfree' event.
// Guarded for the server: Next prerenders even 'use client' pages at build
// time, and Settings reads this during useState init. Falls back to the same
// default the storage check implies (`!== '0'` — i.e. ON unless explicitly
// turned off), so the prerendered HTML matches what the client hydrates to.
export const handsFreeOn = () =>
  typeof window === 'undefined' || localStorage.getItem('hq_voice_handsfree') !== '0';

export default function VoiceOrb() {
  const [health, setHealth] = useState(null); // { voice, voice_running }
  const [wakeWord, setWakeWord] = useState('jarvis');
  const [state, setState] = useState('off');
  const [bubble, setBubble] = useState(null); // { text, kind: 'info' | 'error' }
  const rig = useRef(null); // { ws, ctx, stream, node, analyser, ttsAnalyser, lvlTimer, sources, nextTime, endTimer, meta, opened }
  const btnRef = useRef(null);
  const canvasRef = useRef(null);
  const faceRef = useRef(null);
  const stateRef = useRef('off');
  const bubbleTimer = useRef(null);
  const userKilled = useRef(false); // explicit kill click — don't auto-re-arm until reload/re-enable

  useEffect(() => {
    api.get('/os/health').then(setHealth).catch(() => {});
    return () => { disarm(); clearTimeout(bubbleTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hands-free: auto-arm the mic once voice is confirmed available, so Jarvis
  // is listening for his name with no click. In the Electron app the mic is
  // auto-granted (seamless); in a browser the FIRST time may need one grant
  // (permission then persists and every later load is automatic). A previous
  // explicit kill-click suppresses auto-arm until reload / re-enable.
  useEffect(() => {
    if (!health?.voice || health.voice_running === false) return;
    if (!handsFreeOn() || userKilled.current) return;
    if (rig.current || state !== 'off') return;
    arm({ auto: true });
    const onToggle = () => { if (handsFreeOn() && !rig.current && !userKilled.current) arm({ auto: true }); };
    window.addEventListener('hq-handsfree', onToggle);
    return () => window.removeEventListener('hq-handsfree', onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [health]);

  // The mini head: three.js is dynamically imported here (its own chunk) so it
  // never blocks first paint. Created once the canvas exists and voice is on;
  // it stares at the cursor from its corner.
  useEffect(() => {
    if (!health?.voice || !canvasRef.current || faceRef.current) return;
    let disposed = false;
    let cleanup = () => {};
    import('../jarvis/holoRenderer.js').then(({ HoloFace }) => {
      if (disposed || !canvasRef.current) return;
      const r = new HoloFace(canvasRef.current, { theme: health.face_theme || 'ember', mini: true });
      faceRef.current = r;
      const ro = new ResizeObserver(() => r.resize());
      ro.observe(canvasRef.current);
      const onMove = (e) => {
        // Normalize by the FULL viewport: the orb sits in a corner, so dividing
        // by half the screen saturated at ±1 almost immediately and the head
        // looked frozen. This keeps the whole screen inside the useful range.
        const rect = canvasRef.current.getBoundingClientRect();
        const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
        r.setPointer(
          Math.max(-1, Math.min(1, (e.clientX - cx) / (window.innerWidth * 0.55))),
          Math.max(-1, Math.min(1, (e.clientY - cy) / (window.innerHeight * 0.55)))
        );
      };
      window.addEventListener('pointermove', onMove);
      cleanup = () => {
        ro.disconnect();
        window.removeEventListener('pointermove', onMove);
        r.dispose();
        faceRef.current = null;
      };
    }).catch(() => {});
    return () => { disposed = true; cleanup(); };
  }, [health]);

  // voice state -> face state
  useEffect(() => {
    stateRef.current = state;
    const map = { off: 'idle', connecting: 'thinking', idle: 'idle', listening: 'listening', thinking: 'thinking', speaking: 'speaking' };
    faceRef.current?.setState(map[state] || 'idle');
    if (state === 'off') faceRef.current?.setLevel(0);
  }, [state]);

  function say(text, kind = 'info', ms = 4500) {
    clearTimeout(bubbleTimer.current);
    setBubble({ text, kind });
    bubbleTimer.current = setTimeout(() => setBubble(null), kind === 'error' ? 8000 : ms);
  }

  function stopPlayback(r) {
    for (const s of r.sources) { try { s.stop(); } catch { /* done */ } }
    r.sources = [];
    r.nextTime = 0;
    clearTimeout(r.endTimer);
  }

  async function arm({ auto = false } = {}) {
    if (health && health.voice_running === false) {
      if (!auto) say(
        health.voice
          ? 'Voice models are missing on the server — run `npm run os:models` and restart HQ.'
          : 'Voice is disabled in config/os.toml.',
        'error'
      );
      return;
    }
    userKilled.current = false;
    setState('connecting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const ctx = new AudioContext();
      // Auto-arm has no user gesture; nudge the context awake so the worklet
      // processes mic frames and TTS can play (Electron allows this; a browser
      // may keep OUTPUT suspended until the first click — mic INPUT still runs).
      try { await ctx.resume(); } catch { /* stays suspended until a gesture */ }
      await ctx.audioWorklet.addModule(
        URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
      );
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'hq-pcm-down');
      src.connect(node); // worklet is a sink; no need to reach the speakers
      // Mic analyser drives the head while it hears you; the TTS analyser
      // drives the mouth while he talks.
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const ttsAnalyser = ctx.createAnalyser();
      ttsAnalyser.fftSize = 512;
      ttsAnalyser.connect(ctx.destination);

      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/os/voice`);
      ws.binaryType = 'arraybuffer';
      const r = {
        ws, ctx, stream, node, analyser, ttsAnalyser, lvlTimer: null,
        sources: [], nextTime: 0, endTimer: null, meta: null, opened: false,
      };
      rig.current = r;

      const lvlBuf = new Uint8Array(512);
      r.lvlTimer = setInterval(() => {
        const an = stateRef.current === 'speaking' ? r.ttsAnalyser : r.analyser;
        an.getByteTimeDomainData(lvlBuf);
        let sum = 0;
        for (let i = 0; i < lvlBuf.length; i++) { const v = (lvlBuf[i] - 128) / 128; sum += v * v; }
        const lvl = Math.min(1, Math.sqrt(sum / lvlBuf.length) * 4);
        faceRef.current?.setLevel(lvl);
      }, 90);

      node.port.onmessage = (e) => {
        if (ws.readyState === 1) ws.send(e.data);
      };

      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') {
          // binary TTS PCM — schedule playback
          if (!r.meta) return;
          const i16 = new Int16Array(e.data);
          const f32 = new Float32Array(i16.length);
          for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
          const buf = ctx.createBuffer(1, f32.length, r.meta.sampleRate);
          buf.copyToChannel(f32, 0);
          const srcNode = ctx.createBufferSource();
          srcNode.buffer = buf;
          srcNode.connect(r.ttsAnalyser);
          const at = Math.max(ctx.currentTime + 0.02, r.nextTime);
          srcNode.start(at);
          r.nextTime = at + buf.duration;
          r.sources.push(srcNode);
          return;
        }
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'voice.state') setState(msg.state);
        else if (msg.type === 'voice.hello') setWakeWord(msg.wake_word);
        else if (msg.type === 'voice.transcript') say(`heard: “${msg.text}”`);
        else if (msg.type === 'voice.timeout') say('Didn’t catch any speech — back to standby.');
        else if (msg.type === 'voice.audio_meta') r.meta = msg;
        else if (msg.type === 'voice.stop_audio') stopPlayback(r);
        else if (msg.type === 'voice.audio_end') {
          clearTimeout(r.endTimer);
          const waitMs = Math.max(0, (r.nextTime - ctx.currentTime) * 1000) + 60;
          r.endTimer = setTimeout(() => {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'playback-done' }));
          }, waitMs);
        }
      };
      ws.onopen = () => {
        r.opened = true;
        setState('idle');
        say(`Hands-free — just say “${wakeWord}”`);
      };
      ws.onclose = () => {
        if (rig.current === r) {
          if (!r.opened) say('Couldn’t reach the voice server — is HQ’s backend running with voice enabled?', 'error');
          cleanup(r);
          setState('off');
        }
      };
    } catch (e) {
      // Auto-arm on first load can hit "permission needs a user gesture" — that
      // is not an error to shout about; hint gently and let the click grant it.
      if (auto && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) {
        say(`Click me once to enable hands-free “${wakeWord}”.`);
      } else {
        say(micErrorText(e), 'error');
      }
      setState('off');
    }
  }

  function cleanup(r) {
    stopPlayback(r);
    clearInterval(r.lvlTimer);
    faceRef.current?.setLevel(0);
    try { r.node?.disconnect(); } catch { /* fine */ }
    try { r.stream?.getTracks().forEach((t) => t.stop()); } catch { /* fine */ }
    try { r.ctx?.close(); } catch { /* fine */ }
    if (rig.current === r) rig.current = null;
  }

  function disarm({ byUser = false } = {}) {
    if (byUser) userKilled.current = true; // suppress hands-free auto-re-arm until reload/re-enable
    const r = rig.current;
    if (!r) return;
    try { r.ws.send(JSON.stringify({ type: 'kill' })); } catch { /* closing anyway */ }
    try { r.ws.close(); } catch { /* fine */ }
    cleanup(r);
    setState('off');
  }

  if (!health?.voice) return null;
  const tip = typeof STATE_TIP[state] === 'function' ? STATE_TIP[state](wakeWord) : STATE_TIP[state];

  return (
    <>
      {bubble && (
        <div className={`voice-orb-bubble ${bubble.kind}`} onClick={() => setBubble(null)}>
          {bubble.text}
        </div>
      )}
      <button
        ref={btnRef}
        className={`voice-orb ${state}`}
        title={tip}
        aria-label={tip}
        onClick={() => (state === 'off' ? arm() : disarm({ byUser: true }))}
      >
        <canvas ref={canvasRef} className="voice-orb-face" />
      </button>
    </>
  );
}
