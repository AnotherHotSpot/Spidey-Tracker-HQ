'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Lets Jarvis drive the screen: the open_window tool broadcasts
// { type: 'ui.navigate', path } over /api/os/ws and this global, invisible
// listener routes there. Mounted once in the (app) layout so it works on
// every page, including the full-screen Jarvis face.
export default function OsNavigator() {
  const router = useRouter();

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    let closed = false;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'ui.navigate' && typeof m.path === 'string' && m.path.startsWith('/')) {
          router.push(m.path);
        }
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; ws?.close(); };
  }, [router]);

  return null;
}
