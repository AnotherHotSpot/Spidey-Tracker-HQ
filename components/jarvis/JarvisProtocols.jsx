'use client';

import { useEffect, useState } from 'react';
import { useProtocols } from '@/components/os/useProtocols';
import { studyLabel } from '@/components/os/ProtocolBar';

// The protocol dock for the full-screen Jarvis page. The page sits at z-index
// 500 and covers the global ProtocolBar, so this is the on-page way to see and
// flip protocols without voice. A top-right "◆ PROTOCOLS" tile opens a panel of
// clickable tiles: Content, All Ears, and Study toggle on click; Deadman is
// voice-only (it can never be armed by a click — by design), so its tile just
// shows status and reminds you to say it.

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export default function JarvisProtocols() {
  const { protocols: p, deadman, toggle } = useProtocols();
  const [open, setOpen] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const [hint, setHint] = useState(false);

  // Local countdown tick for the Study tile (the pill is hidden on this page).
  useEffect(() => {
    if (!p?.study?.active) { setRemaining(0); return; }
    const end = p.study.ends_at;
    const tick = () => setRemaining(Math.max(0, end - Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [p?.study?.active, p?.study?.ends_at]);

  const build = !!p?.build?.active;
  const content = !!p?.content?.active;
  const allEars = !!p?.all_ears?.active;
  const study = !!p?.study?.active;
  const activeCount = (build ? 1 : 0) + (content ? 1 : 0) + (allEars ? 1 : 0) + (study ? 1 : 0);

  const flip = (name, next) => toggle(name, next).catch(() => {});

  return (
    <div className="jarvis-protocols">
      <button
        className={`jp-toggle${open ? ' open' : ''}${activeCount ? ' has-active' : ''}${content ? ' masked' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Protocols"
      >
        ◆ PROTOCOLS{activeCount ? ` · ${activeCount}` : ''}
      </button>

      {open && (
        <div className="jp-panel">
          <button className={`jp-tile${build ? ' active' : ''}`} onClick={() => flip('build', !build)}>
            <span className="jp-name">Build Mode</span>
            <span className="jp-sub">{build ? 'Opus · heavy work' : 'faster chat'}</span>
            {build && <span className="jp-dot" />}
          </button>

          <button className={`jp-tile${content ? ' active' : ''}`} onClick={() => flip('content', !content)}>
            <span className="jp-name">Content</span>
            <span className="jp-sub">{content ? 'masking on' : 'mask my data'}</span>
            {content && <span className="jp-dot" />}
          </button>

          <button className={`jp-tile${allEars ? ' active' : ''}`} onClick={() => flip('all_ears', !allEars)}>
            <span className="jp-name">All Ears</span>
            <span className="jp-sub">{allEars ? 'listening' : 'always listen'}</span>
            {allEars && <span className="jp-dot" />}
          </button>

          <button className={`jp-tile${study ? ' active' : ''}`} onClick={() => flip('study', !study)}>
            <span className="jp-name">Study Mode</span>
            <span className="jp-sub">
              {study
                ? `${fmt(remaining)} · ${studyLabel(p.study)}`
                : p?.study?.pomodoro
                  ? `${p?.study?.minutes || 25} min · pomodoro`
                  : `${p?.study?.minutes || 60}-min timer`}
            </span>
            {study && <span className="jp-dot" />}
          </button>

          {/* Deadman is voice-only — this tile never fires it, it only explains. */}
          <button
            className={`jp-tile danger voice-only${deadman.armed ? ' armed' : ''}`}
            onClick={() => { setHint(true); setTimeout(() => setHint(false), 3600); }}
          >
            <span className="jp-name">Deadman</span>
            <span className="jp-sub">
              {!p?.deadman?.available ? 'disabled in config'
                : deadman.armed ? 'ARMED — say “Confirm Deadman”'
                : hint ? 'say “Activate Deadman Protocol”'
                : 'voice only'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
