'use client';

// Settings ▸ Lock — enrollment and the lock's switches.
//
// The order of operations here is deliberate and is the lockout interlock made
// visible: a passphrase is set FIRST and is always required, the face is added
// second and is always optional, and the "Lock HQ" switch only appears once
// something exists to unlock with. You cannot reach a state where HQ is locked
// and you have no way in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { readFrame, closeFaceLandmarker } from './faceSignature';

// More frames than the unlock scan: this set defines the reference face AND
// calibrates the match tolerance from its own spread, so a wider, more honest
// sample directly buys a threshold that fits real day-to-day variation.
const ENROLL_FRAMES = 14;
const ENROLL_MS = 15000;

export default function LockSettings() {
  const [status, setStatus] = useState(null);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [current, setCurrent] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [frames, setFrames] = useState([]);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/os/lock');
      setStatus(await res.json());
    } catch { setErr('Could not read lock status.'); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const stopCamera = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    for (const t of streamRef.current?.getTracks() || []) {
      try { t.stop(); } catch { /* already stopped */ }
    }
    streamRef.current = null;
    setCapturing(false);
  }, []);

  useEffect(() => () => { stopCamera(); closeFaceLandmarker(); }, [stopCamera]);

  async function capture() {
    setErr(''); setMsg(''); setFrames([]); setProgress(0);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' } });
    } catch {
      setErr('No camera available. You can still use a passphrase-only lock.');
      return;
    }
    streamRef.current = stream;
    setCapturing(true);
    const video = videoRef.current;
    video.srcObject = stream;
    try { await video.play(); } catch { /* raced unmount */ }

    const got = [];
    const deadline = Date.now() + ENROLL_MS;

    const tick = async () => {
      if (!streamRef.current) return;
      if (got.length >= ENROLL_FRAMES || Date.now() > deadline) {
        stopCamera();
        setFrames(got);
        setMsg(
          got.length >= ENROLL_FRAMES
            ? `Captured ${got.length} frames. Set a passphrase below and save.`
            : `Only captured ${got.length} good frames — try again in better light, facing the camera.`
        );
        return;
      }
      try {
        const f = await readFrame(video, performance.now());
        // Same quality bar as unlocking: square-on and eyes open. Enrolling
        // frames the unlock path would reject is how you build a reference the
        // user can never match.
        if (f?.signature && f.frontal && f.blink < 0.2) {
          got.push(Array.from(f.signature));
          setProgress(got.length);
        }
      } catch (e) {
        stopCamera();
        setErr(`Face model failed to load: ${e.message}`);
        return;
      }
      // Spaced out rather than every animation frame: 14 near-identical frames
      // captured in half a second would understate the natural variation the
      // tolerance is calibrated from.
      timerRef.current = setTimeout(tick, 220);
    };
    tick();
  }

  async function save() {
    setErr(''); setMsg('');
    if (pass.length < 6) { setErr('Passphrase must be at least 6 characters.'); return; }
    if (pass !== pass2) { setErr('Passphrases do not match.'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/os/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'enroll',
          passphrase: pass,
          current_passphrase: current,
          frames: frames.length ? frames : undefined,
        }),
      });
      const json = await res.json();
      if (!json.ok) { setErr(json.error || 'Could not save.'); return; }
      setPass(''); setPass2(''); setCurrent(''); setFrames([]); setProgress(0);
      setMsg(json.has_face
        ? `Saved. Face enrolled from ${json.samples} frames.`
        : 'Saved. Passphrase-only lock (no face enrolled).');
      setStatus(json.status);
    } catch {
      setErr('Could not reach HQ.');
    } finally { setBusy(false); }
  }

  async function setFlag(path, value) {
    setErr('');
    try {
      const res = await fetch('/api/os/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, value }),
      });
      if (!res.ok) { setErr('Could not change that setting.'); return; }
      refresh();
    } catch { setErr('Could not reach HQ.'); }
  }

  async function lockNow() {
    await fetch('/api/os/lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'lock' }),
    });
    refresh();
  }

  async function clearAll() {
    setErr(''); setMsg('');
    const res = await fetch('/api/os/lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'clear', passphrase: current }),
    });
    const json = await res.json();
    if (!json.ok) { setErr(json.error || 'Could not clear.'); return; }
    setCurrent('');
    setMsg('Enrollment removed. HQ will not lock.');
    setStatus(json.status);
  }

  if (!status) return null;

  return (
    <Card>
      <div className="card-title">Lock</div>

      <p className="muted" style={{ fontSize: 12.5, marginBottom: 10 }}>
        Covers HQ when you walk away. Your face is matched locally — the camera
        image never leaves this machine, and what is stored is a set of distance
        ratios, not a photo. Treat it as a screen lock, not encryption:{' '}
        <code>data/hq.db</code> is still plain on disk.
      </p>

      {status.enrolled && (
        <div className="muted" style={{ fontSize: 12.5, marginBottom: 10 }}>
          Enrolled{status.has_face ? ' with a face' : ' (passphrase only)'} ·{' '}
          {status.active ? 'lock is ON' : 'lock is off'}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button onClick={capture} disabled={capturing || busy}>
            {capturing ? `Capturing… ${progress}/${ENROLL_FRAMES}` : status.has_face ? 'Re-scan face' : 'Scan face'}
          </Button>
          {capturing && <Button onClick={stopCamera} variant="secondary">Stop</Button>}
          {frames.length > 0 && !capturing && (
            <span className="muted" style={{ fontSize: 12.5 }}>{frames.length} frames ready</span>
          )}
        </div>

        <video
          ref={videoRef}
          muted
          playsInline
          style={{
            width: '100%', maxWidth: 320, aspectRatio: '4 / 3', objectFit: 'cover',
            transform: 'scaleX(-1)', background: '#000',
            display: capturing ? 'block' : 'none',
          }}
        />

        {status.enrolled && (
          <label className="field">
            <span>Current passphrase (required to change anything)</span>
            <input type="password" value={current} autoComplete="current-password"
                   onChange={(e) => setCurrent(e.target.value)} />
          </label>
        )}

        <label className="field">
          <span>{status.enrolled ? 'New passphrase' : 'Passphrase'} (min 6 characters)</span>
          <input type="password" value={pass} autoComplete="new-password"
                 onChange={(e) => setPass(e.target.value)} />
        </label>
        <label className="field">
          <span>Confirm passphrase</span>
          <input type="password" value={pass2} autoComplete="new-password"
                 onChange={(e) => setPass2(e.target.value)} />
        </label>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={save} disabled={busy || capturing}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
          {status.enrolled && (
            <Button onClick={clearAll} variant="secondary" disabled={busy || capturing}>
              Remove lock
            </Button>
          )}
        </div>

        {status.enrolled && (
          <>
            <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <input type="checkbox" checked={status.enabled} style={{ width: 'auto' }}
                     onChange={(e) => setFlag('lock.enabled', e.target.checked)} />
              <span>Lock HQ on launch and after idle</span>
            </label>
            <label className="field" style={{ maxWidth: 220 }}>
              <span>Re-lock after (minutes, 0 = never)</span>
              <input type="number" min={0} max={240} value={status.idle_minutes}
                     onChange={(e) => setFlag('lock.idle_minutes', Number(e.target.value))} />
            </label>
            {status.has_face && (
              <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <input type="checkbox" checked={status.require_face} style={{ width: 'auto' }}
                       onChange={(e) => setFlag('lock.require_face', e.target.checked)} />
                <span>Hide the passphrase box on the lock screen (face first)</span>
              </label>
            )}
            {status.active && <Button onClick={lockNow} variant="secondary">Lock now</Button>}
          </>
        )}

        {msg && <div className="muted" style={{ fontSize: 12.5 }}>{msg}</div>}
        {err && <div style={{ fontSize: 12.5, color: 'var(--danger, #ff4655)' }}>{err}</div>}
      </div>
    </Card>
  );
}
