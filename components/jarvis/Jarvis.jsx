'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import HoloFace from './HoloFace';
import JarvisProtocols from './JarvisProtocols';
import { useJarvisVoice } from './useJarvisVoice';
import { handsFreeOn } from '@/components/os/VoiceOrb';
import { api } from '@/lib/api';
import './jarvis.css';

// Full-screen Jarvis mode — the holographic face IS the interface, floating in
// dark space. Speak to it (say "Jarvis…") or type; it runs the same agent
// kernel as the rest of HQ/OS, so it can do everything.
const STATE_LABEL = { idle: 'STANDBY', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING' };

export default function Jarvis() {
  const router = useRouter();
  const nav = (to) => router.push(to);
  const v = useJarvisVoice();
  const [text, setText] = useState('');
  const [attribution, setAttribution] = useState('');
  const [face, setFace] = useState(null); // { custom, file } from /os/setup
  const [faceBusy, setFaceBusy] = useState(false);
  const fileRef = useRef(null);
  const autoArmed = useRef(false);

  useEffect(() => {
    api.get('/os/health').then((h) => {
      if (h.face_attribution) setAttribution(h.face_attribution);
    }).catch(() => {});
    api.get('/os/setup').then((s) => setFace(s.face)).catch(() => {});
  }, []);

  // Swap the 3D head from right here: upload installs the model (served live),
  // then a reload lets the renderer probe it. Same endpoint the wizard uses.
  async function uploadFace(f) {
    if (!f) return;
    setFaceBusy(true);
    try {
      const form = new FormData();
      form.append('model', f);
      const res = await fetch('/api/os/setup/face', { method: 'POST', body: form });
      if (!res.ok) throw new Error((await res.json()).error || 'upload failed');
      window.location.reload();
    } catch (e) {
      setFaceBusy(false);
      alert(String(e.message || e));
    }
  }
  async function removeFace() {
    setFaceBusy(true);
    try {
      await fetch('/api/os/setup/face', { method: 'DELETE' });
      window.location.reload();
    } catch {
      setFaceBusy(false);
    }
  }

  // Hands-free: auto-arm the mic once voice is available so he's listening for
  // his name here too (same preference as the corner orb). Runs once.
  useEffect(() => {
    if (v.available && !v.armed && !autoArmed.current && handsFreeOn()) {
      autoArmed.current = true;
      v.arm();
    }
  }, [v.available, v.armed, v.arm]);

  function submit(e) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    v.sendText(t);
  }

  return (
    <div className="jarvis">
      {/* full-viewport face — ember only, by design */}
      <HoloFace state={v.state} levelRef={v.levelRef} theme="ember" className="jarvis-bg" />

      <div className="jarvis-overlay">
        <div className="jarvis-corner">
          <button className="jarvis-exit" onClick={() => nav('/')}>◂ dashboard</button>
        </div>

        <JarvisProtocols />

        <div className={`jarvis-state s-${v.state}`}>{STATE_LABEL[v.state] || v.state}</div>

        <div className="jarvis-bottom">
          <div className="jarvis-caption">
            {v.caption || (v.armed ? 'Say “Jarvis”…' : 'Tap the mic, or type below.')}
          </div>

          {v.actions.map((a) => (
            <div key={a.id} className="jarvis-confirm">
              <div className="jarvis-confirm-tag">CONFIRM · {a.tool}</div>
              <div className="jarvis-confirm-summary">{a.summary}</div>
              <div className="jarvis-confirm-btns">
                <button className="jbtn go" disabled={v.busy} onClick={() => v.decide(a.id, true)}>Do it</button>
                <button className="jbtn" disabled={v.busy} onClick={() => v.decide(a.id, false)}>Cancel</button>
              </div>
            </div>
          ))}

          <form className="jarvis-input" onSubmit={submit}>
            <button
              type="button"
              className={`jarvis-mic ${v.armed ? 'on' : ''}`}
              title={v.available ? (v.armed ? 'Mic live — click to stop' : 'Click to talk') : 'Voice is off in config/os.toml'}
              disabled={!v.available}
              onClick={() => (v.armed ? v.disarm() : v.arm())}
            >
              {v.armed ? '● ' : ''}{v.available ? (v.armed ? 'mic on' : 'talk') : 'voice off'}
            </button>
            <input
              value={text}
              placeholder="…or type to Jarvis"
              disabled={v.busy || v.actions.length > 0}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="jbtn" disabled={v.busy || !text.trim() || v.actions.length > 0}>send</button>
          </form>
        </div>

        <div className="jarvis-attrib">
          <input
            ref={fileRef}
            type="file"
            accept=".glb,.gltf,.obj"
            style={{ display: 'none' }}
            onChange={(e) => uploadFace(e.target.files?.[0])}
          />
          <button
            className="jarvis-facebtn"
            disabled={faceBusy}
            title="Use your own 3D head (.glb / .gltf / .obj, up to 200 MB)"
            onClick={() => fileRef.current?.click()}
          >
            {faceBusy ? 'installing…' : '⬆ 3d model'}
          </button>
          {face?.custom && (
            <button
              className="jarvis-facebtn"
              disabled={faceBusy}
              title={`Remove ${face.file} — back to the built-in sculpt`}
              onClick={removeFace}
            >
              ✕ reset face
            </button>
          )}
          {attribution && <span>{attribution}</span>}
        </div>
      </div>
    </div>
  );
}
