'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMusic, initMusic, controls, fmtTime } from '@/lib/musicStore';

// Persistent transport in the top bar — visible on every page.
export default function MiniPlayer() {
  const s = useMusic();
  const router = useRouter();
  const nav = (to) => router.push(to);

  // Try to connect once on mount; if the user already logged in, MusicKit
  // remembers and playback controls light up automatically.
  useEffect(() => { initMusic(); }, []);

  // Not set up yet, or not signed in → a compact entry point to the Music tab.
  if (s.phase !== 'ready' || !s.authorized || !s.nowPlaying) {
    const label =
      s.phase === 'unconfigured' ? 'Set up Music'
      : s.phase === 'loading' || s.phase === 'idle' ? 'Music'
      : !s.authorized ? 'Connect Music'
      : 'Music';
    return (
      <button className="mini-player idle" onClick={() => nav('/music')} title="Open the Music tab">
        <span className="mp-note">♫</span>
        <span className="mp-idle-label">{label}</span>
      </button>
    );
  }

  const np = s.nowPlaying;
  const pct = s.duration ? (s.currentTime / s.duration) * 100 : 0;

  function scrub(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    controls.seek(ratio * (s.duration || 0));
  }

  return (
    <div className="mini-player">
      {np.artwork
        ? <img className="mp-art" src={np.artwork} alt="" />
        : <span className="mp-note big">♫</span>}
      <div className="mp-meta" onClick={() => nav('/music')} title="Open the Music tab">
        <span className="mp-title">{np.title || 'Now playing'}</span>
        <span className="mp-artist">{np.artist}</span>
      </div>
      <div className="mp-controls">
        <button onClick={controls.prev} title="Previous">⏮</button>
        <button className="mp-play" onClick={controls.toggle} title={s.isPlaying ? 'Pause' : 'Play'}>
          {s.isPlaying ? '⏸' : '▶'}
        </button>
        <button onClick={controls.next} title="Next">⏭</button>
        <button className={s.shuffle ? 'on' : ''} onClick={controls.toggleShuffle} title="Shuffle">🔀</button>
        <button className={s.repeat ? 'on' : ''} onClick={controls.cycleRepeat}
          title={s.repeat === 1 ? 'Repeat one' : s.repeat === 2 ? 'Repeat all' : 'Repeat off'}>
          {s.repeat === 1 ? '🔂' : '🔁'}
        </button>
      </div>
      <div className="mp-time">
        <span>{fmtTime(s.currentTime)}</span>
        <div className="mp-bar" onClick={scrub}>
          <div className="mp-fill" style={{ width: `${pct}%` }} />
        </div>
        <span>{fmtTime(s.duration)}</span>
      </div>
    </div>
  );
}
