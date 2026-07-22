'use client';

import { useEffect, useRef, useState } from 'react';
import { useProtocols } from './useProtocols';
import StudyScreen from './StudyScreen';
import './protocols.css';

// Global chrome for the voice-activated protocols. Rendered once in Layout, on
// every page. It reflects server-held protocol state (fetched once, then kept
// live over the /api/os/ws broadcast bus):
//   • Content Protocol → a persistent banner so a masked screen is never
//     mistaken for real data.
//   • All Ears Protocol → a small "listening" chip.
//   • Study Mode → a floating countdown pill (ticks locally off ends_at).
//   • Deadman → an armed warning banner and, if it ever fires, a wipe overlay.
// None of these are triggered here; the three safe ones can be toggled from
// Jarvis Settings, Deadman only ever by voice.

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Pomodoro-aware label for the study pill ("Focus 2/4", "Break", "Long break").
export const studyLabel = (s) =>
  !s?.pomodoro ? 'Study Mode'
  : s.phase === 'break' ? 'Break'
  : s.phase === 'long_break' ? 'Long break'
  : `Focus ${s.cycle}/${s.cycles}`;

export default function ProtocolBar() {
  const { protocols: p, deadman, studyDone, setStudyDone, toggle, pauseStudy, skipStudy } = useProtocols();
  const [remaining, setRemaining] = useState(0);
  const [studyOpen, setStudyOpen] = useState(false);
  const studyWas = useRef(false);
  const endsAtRef = useRef(0);
  const contentWas = useRef(null);

  // The full-screen study view opens the moment the protocol engages (and when
  // arriving at the app mid-session); minimizing keeps the pill, which reopens
  // it on click. It closes itself when the session ends or is cancelled.
  useEffect(() => {
    const active = !!p?.study?.active;
    if (active && !studyWas.current) setStudyOpen(true);
    if (!active) setStudyOpen(false);
    studyWas.current = active;
  }, [p?.study?.active]);

  // Masking happens server-side per request, so any data already on screen was
  // fetched BEFORE the toggle and is still REAL — the banner would be lying.
  // Reloading on a change makes every open view re-fetch through (or without)
  // the mask, which is what makes "safe to share your screen" actually true.
  // Cheap: toggling is rare, and writes are blocked while masked anyway.
  useEffect(() => {
    const active = p?.content?.active;
    if (active === undefined) return;
    if (contentWas.current === null) { contentWas.current = active; return; } // first read
    if (contentWas.current !== active) {
      contentWas.current = active;
      location.reload();
    }
  }, [p?.content?.active]);

  // Local 1s tick for the study countdown, driven by the server's ends_at.
  // While paused the server's remaining_ms is the frozen truth — no tick.
  useEffect(() => {
    endsAtRef.current = p?.study?.active ? p.study.ends_at : 0;
    if (!p?.study?.active) { setRemaining(0); return; }
    if (p.study.paused) { setRemaining(p.study.remaining_ms); return; }
    const tick = () => setRemaining(Math.max(0, endsAtRef.current - Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [p?.study?.active, p?.study?.paused, p?.study?.ends_at, p?.study?.remaining_ms]);

  async function cancelStudy() {
    try { await toggle('study', false); } catch { /* stays until next broadcast */ }
  }
  async function togglePause() {
    try { await pauseStudy(!p?.study?.paused); } catch { /* stays until next broadcast */ }
  }
  async function skipPhase() {
    try { await skipStudy(); } catch { /* stays until next broadcast */ }
  }

  // A top banner is fixed to the viewport; add body padding so it never covers
  // the topbar. Cleared on unmount and whenever no banner is showing.
  const topBanner = (deadman.armed || p?.content?.active) && !deadman.fired;
  useEffect(() => {
    if (topBanner) document.body.setAttribute('data-protocol-banner', '');
    else document.body.removeAttribute('data-protocol-banner');
    return () => document.body.removeAttribute('data-protocol-banner');
  }, [topBanner]);

  if (deadman.fired) {
    return (
      <div className="deadman-overlay" role="alert">
        <div className="deadman-overlay-inner">
          <div className="deadman-skull">⚠</div>
          <h1>Deadman Protocol executed</h1>
          <p>HQ {deadman.scope === 'all' ? 'has been erased in full' : 'data has been erased'}. This server is going dark.</p>
        </div>
      </div>
    );
  }

  const content = p?.content?.active;
  const allEars = p?.all_ears?.active;
  const study = p?.study?.active;

  return (
    <>
      {deadman.armed && (
        <div className="protocol-banner deadman" role="alert">
          <strong>◆ DEADMAN ARMED</strong>
          <span>Say “confirm deadman” to erase HQ, or anything else to stand down.</span>
        </div>
      )}
      {content && !deadman.armed && (
        <div className="protocol-banner content" role="status">
          <strong>◆ CONTENT MODE</strong>
          <span>Displayed data is masked for privacy — safe to share your screen.</span>
        </div>
      )}

      <div className="protocol-floats">
        {allEars && (
          <div className="protocol-chip allears" title="All Ears — the mic stays open; no wake word needed">
            <span className="dot" /> All Ears
          </div>
        )}
        {study && (
          <div
            className={'protocol-chip study' + (remaining < 60000 && !p.study.paused ? ' ending' : '') + (p.study.paused ? ' paused' : '')}
            onClick={() => setStudyOpen(true)}
            title="Open the study screen"
          >
            <span className="study-clock">{fmt(remaining)}</span>
            <span className="study-label">{p.study.paused ? 'Paused' : studyLabel(p.study)}</span>
            <button
              className="study-pause"
              onClick={(e) => { e.stopPropagation(); togglePause(); }}
              title={p.study.paused ? 'Resume' : 'Pause'}
            >{p.study.paused ? '▶' : '⏸'}</button>
            <button
              className="study-cancel"
              onClick={(e) => { e.stopPropagation(); cancelStudy(); }}
              title="End study session"
            >✕</button>
          </div>
        )}
        {studyDone && !study && (
          <div className="protocol-chip study done" onClick={() => setStudyDone(false)} title="Dismiss">
            <span className="study-clock">0:00</span>
            <span className="study-label">Time’s up — well done</span>
          </div>
        )}
      </div>

      {studyOpen && (
        <StudyScreen study={p?.study} onClose={() => setStudyOpen(false)} onCancel={cancelStudy} onPause={togglePause} onSkip={skipPhase} />
      )}
    </>
  );
}
