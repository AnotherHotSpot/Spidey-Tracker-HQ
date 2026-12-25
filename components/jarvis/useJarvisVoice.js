import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

// Everything the full-screen Jarvis needs, in one hook:
//  • mic capture (AudioWorklet 16k PCM) streamed to /api/os/voice
//  • TTS playback with an AnalyserNode so the face's mouth tracks the voice
//  • a mic AnalyserNode so the face reacts while it listens
//  • kernel state (idle/listening/thinking/speaking) + captions
//  • text turns via /os/agent/chat with confirmation cards
//
// levelRef.current (0..1) is updated every frame from whichever analyser is
// relevant to the current state; the renderer polls it (no per-frame React).

const FRAME = 1280; // 80ms @ 16k
const WORKLET = `
class PcmDown extends AudioWorkletProcessor {
  constructor(){ super(); this.ratio = sampleRate/16000; this.t=0; this.out=[]; this.prev=0; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0]; if(!ch) return true;
    for(let i=0;i<ch.length;i++){
      while(this.t<1){ this.out.push(this.prev*(1-this.t)+ch[i]*this.t); this.t+=this.ratio; }
      this.t-=1; this.prev=ch[i];
    }
    while(this.out.length>=${FRAME}){
      const f=this.out.splice(0,${FRAME}); const i16=new Int16Array(${FRAME});
      for(let j=0;j<${FRAME};j++){ const v=Math.max(-1,Math.min(1,f[j])); i16[j]=v<0?v*32768:v*32767; }
      this.port.postMessage(i16.buffer,[i16.buffer]);
    }
    return true;
  }
}
registerProcessor('hq-pcm-down', PcmDown);
`;

export function useJarvisVoice() {
  const [available, setAvailable] = useState(false);
  const [armed, setArmed] = useState(false);
  const [state, setState] = useState('idle');
  const [caption, setCaption] = useState('');
  const [heard, setHeard] = useState('');
  const [actions, setActions] = useState([]);
  const [busy, setBusy] = useState(false);
  const levelRef = useRef(0);
  const rig = useRef(null);
  const play = useRef(null);     // playback-only rig for typed turns: { ctx, analyser, buf, source, sources }
  const speakGen = useRef(0);    // bumped to cancel an in-flight/playing spoken reply
  const sessionRef = useRef(null);
  const stateRef = useRef('idle');
  const lockedOut = useRef(false); // the lock (4003) took the mic: give it back on unlock
  const turnRef = useRef(null);  // active streamed text turn: { gen, text, splitFrom, chain, nextTime, spoke, ttsFailed }
  const setStateBoth = (s) => { stateRef.current = s; setState(s); };

  useEffect(() => {
    api.get('/os/health').then((h) => setAvailable(Boolean(h.voice) && h.voice_running !== false)).catch(() => {});
    return () => { stopSpeak(); teardown(); try { play.current?.ctx.close(); } catch { /* fine */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Behind the lock he says nothing. This stays when the page is left: he reads an
  // answer that comes later out on the next one.
  useEffect(() => {
    window.addEventListener('hq:locked', () => {
      stopSpeak();
      if (stateRef.current === 'speaking') setStateBoth('idle');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- token stream (latency): captions render as the model writes, and TTS
  // is synthesized sentence-by-sentence so speech starts after the FIRST
  // sentence instead of after the whole reply.
  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    let closed = false;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type !== 'agent.token') return;
        if (m.session_id && sessionRef.current && m.session_id !== sessionRef.current) return;
        const t = turnRef.current;
        if (!t || t.gen !== speakGen.current) return;
        t.text += m.text;
        setCaption(t.text);
        drainSentences(t, false);
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; ws?.close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mirror of the backend SentenceSplitter: emit complete sentences ≥24 chars,
  // don't split on abbreviations; flush takes whatever remains.
  const ABBREV = /(?:\b(?:Dr|Mr|Mrs|Ms|Prof|St|vs|etc|e\.g|i\.e)|\b[A-Z])\.$/;
  function drainSentences(t, flush) {
    const re = /[.!?…]["')\]]?(?=\s)/g;
    re.lastIndex = 0;
    const buf = t.text;
    let m;
    while ((m = re.exec(buf)) !== null) {
      const end = m.index + m[0].length;
      if (end <= t.splitFrom) continue;
      const candidate = buf.slice(t.splitFrom, end).trim();
      if (candidate.length < 24) continue;
      if (ABBREV.test(candidate)) continue;
      t.splitFrom = end;
      enqueueSentence(t, candidate);
    }
    if (flush) {
      const rest = buf.slice(t.splitFrom).trim();
      t.splitFrom = buf.length;
      if (rest) enqueueSentence(t, rest);
    }
  }

  // Serialized synth+decode; playback is scheduled back-to-back so sentences
  // abut while the next one is still synthesizing.
  function enqueueSentence(t, sentence) {
    const gen = t.gen;
    t.chain = t.chain.then(async () => {
      if (gen !== speakGen.current) return;
      const res = await fetch('/api/os/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sentence }),
      });
      if (!res.ok) { t.ttsFailed = true; return; }
      const wav = await res.arrayBuffer();
      if (gen !== speakGen.current) return;
      const p = playRig();
      await p.ctx.resume();
      const buf = await p.ctx.decodeAudioData(wav);
      if (gen !== speakGen.current) return;
      const src = p.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(p.analyser);
      const at = Math.max(p.ctx.currentTime + 0.02, t.nextTime || 0);
      src.start(at);
      t.nextTime = at + buf.duration;
      p.sources.push(src);
      t.spoke = true;
      if (stateRef.current !== 'speaking') setStateBoth('speaking');
    }).catch(() => { t.ttsFailed = true; });
  }

  function beginTurn() {
    stopSpeak();
    const t = {
      gen: ++speakGen.current,
      text: '', splitFrom: 0,
      chain: Promise.resolve(), nextTime: 0,
      spoke: false, ttsFailed: false,
    };
    turnRef.current = t;
    return t;
  }

  // Called on the 'done' checkpoint: flush the tail, then idle when playback drains.
  function finishTurnSpeech(t, finalText) {
    drainSentences(t, true);
    t.chain = t.chain.then(() => {
      if (t.gen !== speakGen.current) return;
      if (!t.spoke) { speakClient(finalText); return; } // WS/TTS never produced audio
      const p = play.current;
      const waitMs = Math.max(0, ((t.nextTime || 0) - (p?.ctx.currentTime || 0)) * 1000) + 80;
      setTimeout(() => {
        if (t.gen === speakGen.current && stateRef.current === 'speaking') setStateBoth('idle');
      }, waitMs);
    });
  }

  // ---- analyser polling: mic RMS while listening, TTS RMS while speaking -----
  // Speaking audio comes from the mic rig's analyser (voice turns) or the
  // playback rig's (typed turns) — whichever exists.
  useEffect(() => {
    let raf;
    const tick = () => {
      const r = rig.current;
      const p = play.current;
      let an = null, buf = null;
      if (stateRef.current === 'speaking') {
        if (r) { an = r.ttsAnalyser; buf = r.buf; }
        if (p && (p.source || p.sources.length)) { an = p.analyser; buf = p.buf; }
      } else if (stateRef.current === 'listening' && r) {
        an = r.micAnalyser; buf = r.buf;
      }
      let lvl = 0;
      if (an) {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        lvl = Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
      }
      levelRef.current += (lvl - levelRef.current) * 0.4;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  function stopPlayback(r) {
    for (const s of r.sources) { try { s.stop(); } catch { /* done */ } }
    r.sources = []; r.nextTime = 0;
  }

  const arm = useCallback(async () => {
    if (rig.current) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      const ctx = new AudioContext();
      await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'hq-pcm-down');
      const micAnalyser = ctx.createAnalyser(); micAnalyser.fftSize = 512;
      const ttsAnalyser = ctx.createAnalyser(); ttsAnalyser.fftSize = 512;
      ttsAnalyser.connect(ctx.destination);
      src.connect(node); src.connect(micAnalyser);

      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/os/voice`);
      ws.binaryType = 'arraybuffer';
      const r = { ws, ctx, stream, node, micAnalyser, ttsAnalyser, buf: new Uint8Array(512),
                  sources: [], nextTime: 0, meta: null, opened: false };
      rig.current = r;

      node.port.onmessage = (e) => { if (ws.readyState === 1) ws.send(e.data); };
      ws.onopen = () => { r.opened = true; setArmed(true); setStateBoth('idle'); setCaption('Listening — say “Spidey”…'); };
      ws.onclose = (ev) => {
        if (rig.current === r) {
          if (!r.opened) setCaption('Couldn’t reach the voice server — is voice enabled in config/os.toml?');
          teardown();
          if (ev.code === 4003) {
            lockedOut.current = true;
            window.dispatchEvent(new CustomEvent('hq:locked')); // this page may not know yet
          }
        }
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') {
          if (!r.meta) return;
          const i16 = new Int16Array(e.data);
          const f32 = new Float32Array(i16.length);
          for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
          const buf = ctx.createBuffer(1, f32.length, r.meta.sampleRate);
          buf.copyToChannel(f32, 0);
          const sNode = ctx.createBufferSource();
          sNode.buffer = buf; sNode.connect(r.ttsAnalyser);
          const at = Math.max(ctx.currentTime + 0.02, r.nextTime);
          sNode.start(at); r.nextTime = at + buf.duration; r.sources.push(sNode);
          return;
        }
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'voice.state') setStateBoth(m.state);
        else if (m.type === 'voice.wake') setCaption('…');
        else if (m.type === 'voice.transcript') { setHeard(m.text); setCaption(`“${m.text}”`); }
        else if (m.type === 'voice.audio_meta') r.meta = m;
        else if (m.type === 'voice.stop_audio') {
          stopPlayback(r);
          // A spoken interrupt (or the kill switch) also silences any typed-turn
          // reply still playing through the separate playback rig.
          if (m.reason === 'barge-in' || m.reason === 'kill') stopSpeak();
        }
        else if (m.type === 'voice.audio_end') {
          const waitMs = Math.max(0, (r.nextTime - ctx.currentTime) * 1000) + 60;
          setTimeout(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'playback-done' })); }, waitMs);
        }
      };
    } catch (err) {
      const friendly =
        err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
          ? 'Microphone blocked — allow mic access for HQ in your browser/OS settings.'
          : err.name === 'NotFoundError' ? 'No microphone found.'
          : `Mic error: ${err.message}`;
      setCaption(friendly);
    }
  }, []);

  function teardown() {
    const r = rig.current; if (!r) { setArmed(false); return; }
    try { r.ws.readyState === 1 && r.ws.send(JSON.stringify({ type: 'kill' })); } catch { /* closing */ }
    try { r.ws.close(); } catch { /* fine */ }
    stopPlayback(r);
    try { r.node?.disconnect(); } catch { /* */ }
    try { r.stream?.getTracks().forEach((t) => t.stop()); } catch { /* */ }
    try { r.ctx?.close(); } catch { /* */ }
    rig.current = null;
    setArmed(false); setStateBoth('idle');
  }

  const disarm = useCallback(() => { teardown(); setCaption(''); }, []);

  // The lock closed the microphone. It comes back when HQ opens.
  useEffect(() => {
    const onUnlocked = () => {
      if (lockedOut.current && !rig.current) arm();
      lockedOut.current = false;
    };
    window.addEventListener('hq:unlocked', onUnlocked);
    return () => window.removeEventListener('hq:unlocked', onUnlocked);
  }, [arm]);

  // ---- text turns (typing) route through the same kernel --------------------
  // The POST still carries the checkpoint result, but captions + speech happen
  // LIVE off the token stream (see the /api/os/ws effect above).
  const sendText = useCallback(async (text) => {
    const t = (text || '').trim();
    if (!t || busy) return;
    beginTurn();
    setHeard(t); setCaption('…'); setBusy(true); setStateBoth('thinking');
    try {
      const r = await api.post('/os/agent/chat', { message: t, session_id: sessionRef.current });
      handleText(r);
    } catch (e) { setCaption(e.message); setStateBoth('idle'); }
    finally { setBusy(false); }
  }, [busy]);

  const decide = useCallback(async (id, approve) => {
    beginTurn();
    setBusy(true);
    try {
      const r = await api.post('/os/agent/confirm', { session_id: sessionRef.current, action_id: id, approve });
      handleText(r);
    } catch (e) { setCaption(e.message); }
    finally { setBusy(false); }
  }, []);

  function handleText(r) {
    if (r.session_id) sessionRef.current = r.session_id;
    const t = turnRef.current;
    turnRef.current = null;
    if (r.status === 'confirmation_required') {
      stopSpeak(); // cut any mid-stream speech; the readback card takes over
      setActions(r.actions || []); setCaption('Confirm the action below.'); setStateBoth('idle');
    } else if (r.status === 'done' || r.status === 'refused') {
      setActions([]); setCaption(r.text || '');
      if (t && t.gen === speakGen.current && t.text) finishTurnSpeech(t, r.text);
      else speakClient(r.text); // tokens never arrived (WS down) — speak the whole reply
    } else if (r.status === 'aborted') {
      // The user interrupted the run (wake word / kill switch): go quiet, no error.
      stopSpeak();
      setActions([]); setStateBoth('idle');
    } else {
      stopSpeak();
      setActions([]); setCaption(r.error || 'Something went wrong.'); setStateBoth('idle');
    }
  }

  // Speak a typed turn's reply out loud: server Piper TTS first (same voice as
  // the mic pipeline), browser speechSynthesis if the server can't, and a
  // silent mouth envelope as the last resort.
  function stopSpeak() {
    speakGen.current++;
    turnRef.current = null;
    const p = play.current;
    if (p) {
      if (p.source) { try { p.source.stop(); } catch { /* done */ } p.source = null; }
      for (const s of p.sources) { try { s.stop(); } catch { /* done */ } }
      p.sources = [];
    }
    try { window.speechSynthesis?.cancel(); } catch { /* unsupported */ }
  }

  function playRig() {
    let p = play.current;
    if (!p) {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
      analyser.connect(ctx.destination);
      p = { ctx, analyser, buf: new Uint8Array(512), source: null, sources: [] };
      play.current = p;
    }
    return p;
  }

  async function speakClient(text) {
    if (!text) { setStateBoth('idle'); return; }
    stopSpeak();
    const gen = ++speakGen.current;
    setStateBoth('speaking');

    try {
      const res = await fetch('/api/os/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.status === 423) { setStateBoth('idle'); return; } // locked: nor may the browser's voice read it out
      if (!res.ok) throw new Error(`tts ${res.status}`);
      const wav = await res.arrayBuffer();
      if (gen !== speakGen.current) return; // superseded while synthesizing
      const p = playRig();
      await p.ctx.resume();
      const buf = await p.ctx.decodeAudioData(wav);
      if (gen !== speakGen.current) return;
      const source = p.ctx.createBufferSource();
      source.buffer = buf;
      source.connect(p.analyser);
      source.onended = () => {
        if (gen === speakGen.current) {
          p.source = null;
          if (stateRef.current === 'speaking') setStateBoth('idle');
        }
      };
      p.source = source;
      source.start();
      return;
    } catch { /* fall through to the browser voice */ }

    if (gen !== speakGen.current) return;
    if (window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
      const u = new SpeechSynthesisUtterance(text);
      u.onend = () => { if (gen === speakGen.current && stateRef.current === 'speaking') setStateBoth('idle'); };
      window.speechSynthesis.speak(u);
      envelope(text, gen);
      return;
    }
    envelope(text, gen, /* endWhenDone */ true);
  }

  // Synthetic mouth motion for when no analyser is driving the face.
  function envelope(text, gen, endWhenDone = false) {
    const dur = Math.min(6000, 900 + text.length * 28);
    const t0 = performance.now();
    const tick = () => {
      if (gen !== speakGen.current || stateRef.current !== 'speaking') { levelRef.current = 0; return; }
      const p = (performance.now() - t0) / dur;
      if (p >= 1) {
        levelRef.current = 0;
        if (endWhenDone) setStateBoth('idle');
        return;
      }
      levelRef.current = (0.35 + 0.45 * Math.abs(Math.sin(p * 34))) * (1 - p * 0.5);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  return { available, armed, state, caption, heard, actions, busy, levelRef, arm, disarm, sendText, decide };
}
