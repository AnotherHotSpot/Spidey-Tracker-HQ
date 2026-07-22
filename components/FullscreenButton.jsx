'use client';

import { useEffect, useState } from 'react';

// The Electron shell (the default, `npm run app`) exposes window.hqDesktop
// via electron/preload.cjs — go through that IPC path there, since the
// HTML5 Fullscreen API doesn't reliably reach the BrowserWindow. Fall back
// to the standard Fullscreen API for the WebView2/Edge shell (a real
// top-level browser window, where requestFullscreen() works normally).
// F11 does the same toggle in both shells; this button is the click
// equivalent.
export default function FullscreenButton() {
  const [active, setActive] = useState(false);
  const desktop = typeof window !== 'undefined' ? window.hqDesktop : undefined;

  useEffect(() => {
    if (desktop) {
      desktop.isFullscreen().then(setActive).catch(() => {});
      return;
    }
    const onChange = () => setActive(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [desktop]);

  function toggle() {
    if (desktop) {
      desktop.toggleFullscreen().then(setActive).catch(() => {});
      return;
    }
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  return (
    <button
      className="fullscreen-btn"
      onClick={toggle}
      title={active ? 'Exit fullscreen (F11)' : 'Fullscreen (F11)'}
      aria-label="Toggle fullscreen"
      aria-pressed={active}
    >
      ⛶
    </button>
  );
}
