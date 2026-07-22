'use client';

import { useEffect, useState } from 'react';

// Full-screen Study Mode view (v0.60.0). Opens automatically when the protocol
// engages (ProtocolBar owns the open/closed state): a big phase countdown plus
// the milestone track — every focus round, short break, and the long break,
// marked done / current / upcoming. ✕ (or Escape) minimizes back to the
// floating pill; clicking the pill reopens it. Sits at z-index 800 so it also
// covers the full-screen /jarvis page (z 500); Deadman's overlay (9999) wins.

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// The whole session as a milestone sequence, e.g. cycles=4 →
// Focus 1 · Break · Focus 2 · Break · Focus 3 · Break · Focus 4 · Long break.
// Legacy single-countdown mode is one lone block.
export function studyMilestones(s) {
  if (!s?.pomodoro) return [{ phase: 'focus', label: 'Study', minutes: s?.minutes }];
  const seq = [];
  for (let i = 1; i <= s.cycles; i++) {
    seq.push({ phase: 'focus', label: `Focus ${i}`, minutes: s.focus_minutes });
    if (i < s.cycles) seq.push({ phase: 'break', label: 'Break', minutes: s.break_minutes });
  }
  seq.push({ phase: 'long_break', label: 'Long break', minutes: s.long_break_minutes });
  return seq;
}

// Where the session currently is in that sequence.
export function milestoneIndex(s) {
  if (!s?.pomodoro) return 0;
  if (s.phase === 'long_break') return 2 * s.cycles - 1;
  return (s.cycle - 1) * 2 + (s.phase === 'break' ? 1 : 0);
}

export default function StudyScreen({ study, onClose, onCancel, onPause, onSkip }) {
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (!study?.active) return;
    if (study.paused) { setRemaining(study.remaining_ms); return; } // frozen
    const tick = () => setRemaining(Math.max(0, study.ends_at - Date.now()));
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [study?.active, study?.paused, study?.ends_at, study?.remaining_ms]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!study?.active) return null;

  const seq = studyMilestones(study);
  const idx = milestoneIndex(study);
  const title =
    study.phase === 'break' ? 'Short break'
    : study.phase === 'long_break' ? 'Long break'
    : study.pomodoro ? `Focus — round ${study.cycle} of ${study.cycles}`
    : 'Study session';

  return (
    <div className="study-screen" role="dialog" aria-label="Study Mode">
      <button className="ss-close" onClick={onClose} title="Minimize — the timer pill stays">✕</button>
      <div className="ss-kicker">◆ STUDY MODE</div>
      <div className={'ss-clock' + (remaining < 60000 && !study.paused ? ' ending' : '') + (study.phase !== 'focus' ? ' rest' : '') + (study.paused ? ' paused' : '')}>
        {fmt(remaining)}
      </div>
      <div className="ss-phase">{study.paused ? `${title} — paused` : title}</div>
      <div className="ss-track">
        {seq.map((m, i) => (
          <div
            key={i}
            className={'ss-mile ' + (i < idx ? 'done' : i === idx ? 'now' : 'todo') + (m.phase !== 'focus' ? ' rest' : '')}
          >
            <span className="ss-mile-dot">{i < idx ? '✓' : ''}</span>
            <span className="ss-mile-name">{m.label}</span>
            <span className="ss-mile-min">{m.minutes}m</span>
          </div>
        ))}
      </div>
      <div className="ss-actions">
        <button className="ss-pause" onClick={onPause}>
          {study.paused ? '▶ Resume' : '⏸ Pause'}
        </button>
        <button className="ss-skip" onClick={onSkip} title="End this phase now">
          {'⏭ ' + (!study.pomodoro ? 'Skip' : study.phase === 'focus' ? 'Skip to break' : 'Skip break')}
        </button>
        <button className="ss-end" onClick={onCancel}>End session</button>
      </div>
    </div>
  );
}
