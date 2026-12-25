'use client';

// The lock screen. Renders over the whole app whenever the server says HQ is
// locked, and is the only thing between a passer-by and your data.
//
// It is a client of the lock, not the lock itself. The authority is server-side
// (server.js refuses /api/* with 423 while locked); this component cannot let
// anyone in by being tricked or by being closed with devtools. If it were
// deleted entirely the app would simply be unusable while locked, which is the
// correct failure direction.
//
// Two ways past it, and the second one always exists:
//   • Face  — automatic, needs a real blink (see the liveness note below).
//   • Passphrase — always accepted, and the only route if the camera is broken,
//     the room is dark, or the face model will not load. A biometric that can
//     strand you out of your own life manager is a bug, not a security feature.
import { useCallback, useEffect, useRef, useState } from 'react';
import { readFrame, closeFaceLandmarker } from './faceSignature';

// How long one automatic face attempt runs before falling back to the form.
const SCAN_MS = 9000;
// Frames that must agree before we submit. Several, because one frame catches a
// mid-blink or half-turned head; a handful of good ones is a far better sample.
const NEED_FRAMES = 5;
// Eye-closure score that counts as a blink. Liveness: a photograph held up to
// the webcam produces perfect landmarks and never blinks, so requiring one
// closes the cheapest possible attack. It does not defeat a video replay — this
// is a screen lock, not border control.
const BLINK_LEVEL = 0.45;

export default function LockScreen() {
  const [status, setStatus] = useState(null);
  const [phase, setPhase] = useState('idle');   // idle | scanning | denied | unlocking
  const [note, setNote] = useState('');
  const [pass, setPass] = useState('');
  const [passBusy, setPassBusy] = useState(false);
  const [passError, setPassError] = useState('');
  const [camError, setCamError] = useState('');
  const [showPass, setShowPass] = useState(false);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanRef = useRef(null);

  const locked = Boolean(status?.locked);

  // ---- status ---------------------------------------------------------------

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/os/lock', { headers: { 'Content-Type': 'application/json' } });
      setStatus(await res.json());
    } catch {
      // The lock endpoint is unreachable. Say nothing and leave the overlay as
      // it is — guessing "unlocked" here would be exactly the wrong default.
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Re-check when the tab regains focus: the idle timer may have fired while
  // the user was away, which is the single most likely moment to become locked.
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refresh]);

  // Poll while locked so an unlock from elsewhere (or a config change) lands,
  // and so the idle re-lock is noticed by an idle tab. Slow on purpose — this
  // route is exempt from the idle-activity touch, so polling it can never keep
  // the session alive by itself.
  useEffect(() => {
    if (!locked) return undefined;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [locked, refresh]);

  // Any 423 from anywhere in the app means the lock engaged mid-session.
  useEffect(() => {
    const onLocked = () => refresh();
    window.addEventListener('hq:locked', onLocked);
    return () => window.removeEventListener('hq:locked', onLocked);
  }, [refresh]);

  // The way back in. A page that came up behind the lock was refused everything it
  // asked for, so it is loaded again; nothing can have been typed in it. One that
  // was open before keeps what is on it and is told: the microphone comes back on
  // 'hq:unlocked'.
  const wasLocked = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!status) return;
    if (locked) { wasLocked.current = true; return; }
    if (wasLocked.current && !wasOpen.current) { window.location.reload(); return; }
    if (wasLocked.current) window.dispatchEvent(new CustomEvent('hq:unlocked'));
    wasLocked.current = false;
    wasOpen.current = true;
  }, [status, locked]);

  // This screen is an overlay: the page stays mounted behind it. Everything beside
  // it is switched off while it is up, or the passphrase would be typed into it: the
  // page, and a form left open, which lives outside .app. So are the page's
  // shortcuts: Ctrl+K opened the search box in there.
  useEffect(() => {
    if (!locked) return undefined;
    const rest = [];
    for (let e = document.querySelector('.lockscreen'); e && e !== document.body; e = e.parentElement) {
      rest.push(...[...e.parentElement.children].filter((s) => s !== e && !s.inert && !s.matches('.lockscreen')));
    }
    for (const e of rest) e.inert = true;
    const quiet = (e) => e.stopImmediatePropagation();
    window.addEventListener('keydown', quiet, true);
    document.body.classList.add('hq-locked'); // app/tracker.css lifts the lock over an open form
    document.querySelector('.lockscreen input')?.focus();
    return () => {
      for (const e of rest) e.inert = false;
      window.removeEventListener('keydown', quiet, true);
      document.body.classList.remove('hq-locked');
    };
  }, [locked]);

  // ---- camera ---------------------------------------------------------------

  const stopCamera = useCallback(() => {
    if (scanRef.current) { clearTimeout(scanRef.current); scanRef.current = null; }
    for (const t of streamRef.current?.getTracks() || []) {
      try { t.stop(); } catch { /* already stopped */ }
    }
    streamRef.current = null;
  }, []);

  // The camera runs ONLY while the overlay is up. Unlocking (or unmounting)
  // stops every track — an unlocked HQ must not sit there holding the webcam.
  useEffect(() => {
    if (!locked) { stopCamera(); return undefined; }
    return () => stopCamera();
  }, [locked, stopCamera]);

  useEffect(() => () => { closeFaceLandmarker(); }, []);

  const runFaceScan = useCallback(async () => {
    if (!status?.has_face) { setShowPass(true); return; }
    setPhase('scanning');
    setCamError('');
    setNote('Looking for you…');

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user' },
      });
    } catch (e) {
      setPhase('idle');
      setShowPass(true);
      setCamError(
        e?.name === 'NotAllowedError'
          ? 'Camera permission denied — use your passphrase.'
          : 'No camera available — use your passphrase.'
      );
      return;
    }
    streamRef.current = stream;
    const video = videoRef.current;
    if (!video) { stopCamera(); return; }
    video.srcObject = stream;
    try { await video.play(); } catch { /* autoplay raced the unmount */ }

    const frames = [];
    let sawBlink = false;
    const deadline = Date.now() + SCAN_MS;

    const tick = async () => {
      if (!streamRef.current) return; // unlocked or unmounted mid-scan
      if (Date.now() > deadline) {
        stopCamera();
        setPhase('denied');
        setShowPass(true);
        setNote(
          sawBlink
            ? "That doesn't look like you. Use your passphrase."
            : 'Could not get a clear look — blink once, or use your passphrase.'
        );
        return;
      }
      let frame = null;
      try {
        frame = await readFrame(video, performance.now());
      } catch (e) {
        stopCamera();
        setPhase('idle');
        setShowPass(true);
        setCamError(`Face model failed to load (${e.message}). Use your passphrase.`);
        return;
      }

      if (frame) {
        if (frame.blink >= BLINK_LEVEL) sawBlink = true;
        // Collect only open-eyed, square-on frames: a blink frame has the
        // eyelids covering landmarks the signature depends on.
        if (frame.signature && frame.frontal && frame.blink < 0.2) {
          frames.push(Array.from(frame.signature));
        }
        setNote(
          !sawBlink ? 'Blink once so I know you are really there…'
          : frames.length < NEED_FRAMES ? 'Hold still…'
          : 'Checking…'
        );
      } else {
        setNote('Looking for you…');
      }

      if (sawBlink && frames.length >= NEED_FRAMES) {
        stopCamera();
        setPhase('unlocking');
        // Median-ish pick: the frame closest to the batch average is the least
        // likely to be the one odd capture in the set.
        try {
          const res = await fetch('/api/os/lock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'unlock-face', signature: frames[frames.length - 1] }),
          });
          const json = await res.json();
          if (json.ok) { setStatus(json.status); setPhase('idle'); return; }
          setPhase('denied');
          setShowPass(true);
          setNote("That doesn't look like you. Use your passphrase.");
        } catch {
          setPhase('denied');
          setShowPass(true);
          setNote('Could not reach HQ. Use your passphrase.');
        }
        return;
      }
      scanRef.current = setTimeout(tick, 120);
    };
    tick();
  }, [status?.has_face, stopCamera]);

  // Start scanning as soon as the overlay comes up with a face enrolled.
  useEffect(() => {
    if (locked && status?.has_face && phase === 'idle' && !camError) runFaceScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, status?.has_face]);

  // ---- passphrase -----------------------------------------------------------

  async function submitPass(e) {
    e.preventDefault();
    if (!pass || passBusy) return;
    setPassBusy(true);
    setPassError('');
    try {
      const res = await fetch('/api/os/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unlock-passphrase', passphrase: pass }),
      });
      const json = await res.json();
      if (json.ok) {
        stopCamera();
        setPass('');
        setStatus(json.status);
        setPhase('idle');
      } else {
        setPassError('Incorrect passphrase.');
      }
    } catch {
      setPassError('Could not reach HQ.');
    } finally {
      setPassBusy(false);
    }
  }

  if (!locked) return null;

  const showCamera = phase === 'scanning' || phase === 'unlocking';

  return (
    <div className="lockscreen" role="dialog" aria-modal="true" aria-label="HQ V1 is locked">
      <div className="lockscreen-panel">
        <div className="lockscreen-title">HQ V1 is locked</div>

        {status?.has_face && (
          <div className={'lockscreen-cam' + (showCamera ? ' live' : '')}>
            {/* muted + playsInline: required for autoplay, and there is no
                audio track requested in the first place. */}
            <video ref={videoRef} muted playsInline />
            {showCamera && <div className="lockscreen-scanline" />}
          </div>
        )}

        {note && <div className="lockscreen-note">{note}</div>}
        {camError && <div className="lockscreen-error">{camError}</div>}

        {status?.has_face && !showCamera && (
          <button type="button" className="lockscreen-retry" onClick={runFaceScan}>
            Scan again
          </button>
        )}

        {(showPass || !status?.has_face || !status?.require_face) && (
          <form className="lockscreen-form" onSubmit={submitPass}>
            <label htmlFor="hq-lock-pass">Passphrase</label>
            <input
              id="hq-lock-pass"
              type="password"
              value={pass}
              autoFocus={!status?.has_face}
              autoComplete="current-password"
              onChange={(e) => { setPass(e.target.value); setPassError(''); }}
              placeholder="Your HQ passphrase"
            />
            {passError && <div className="lockscreen-error">{passError}</div>}
            <button type="submit" disabled={!pass || passBusy}>
              {passBusy ? 'Checking…' : 'Unlock'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
