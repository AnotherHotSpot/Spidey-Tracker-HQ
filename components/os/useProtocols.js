import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { studyChime } from './chime';

// Shared protocol state: the steady protocolsView() (fetched once, kept live off
// the /api/os/ws broadcast) plus the transient events the bus emits (Deadman
// arm/abort/fire, Study end). Used by ProtocolBar (global chrome) and Jarvis
// Settings (the toggles), so there is one source of truth and one socket.
export function useProtocols() {
  const [protocols, setProtocols] = useState(null);
  const [deadman, setDeadman] = useState({ armed: false, fired: false, scope: null });
  const [studyDone, setStudyDone] = useState(false);

  useEffect(() => {
    api.get('/os/protocols').then(setProtocols).catch(() => {});
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws, closed = false;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type === 'protocol.state') {
          setProtocols(m.protocols);
          if (m.protocols.study?.active) setStudyDone(false);
        } else if (m.type === 'protocol.study_phase') {
          studyChime(m.phase);
        } else if (m.type === 'protocol.study_ended') {
          setStudyDone(true);
          studyChime('done');
        } else if (m.type === 'protocol.deadman_armed') {
          setDeadman({ armed: true, fired: false, scope: m.scope });
        } else if (m.type === 'protocol.deadman_aborted') {
          setDeadman((d) => ({ ...d, armed: false }));
        } else if (m.type === 'protocol.deadman_fired') {
          setDeadman({ armed: false, fired: true, scope: m.scope });
        }
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; ws?.close(); };
  }, []);

  const toggle = useCallback(async (protocol, active) => {
    const view = await api.post('/os/protocols', { protocol, active });
    setProtocols(view);
    return view;
  }, []);

  // Pause/resume the study countdown without ending the session.
  const pauseStudy = useCallback(async (paused) => {
    const view = await api.post('/os/protocols', { protocol: 'study', paused });
    setProtocols(view);
    return view;
  }, []);

  // End the current study phase now (focus → break, break → next round).
  const skipStudy = useCallback(async () => {
    const view = await api.post('/os/protocols', { protocol: 'study', skip: true });
    setProtocols(view);
    return view;
  }, []);

  return { protocols, deadman, studyDone, setStudyDone, toggle, pauseStudy, skipStudy };
}
