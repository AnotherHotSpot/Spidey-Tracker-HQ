import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

// The shared agent-chat brain, used by both the /os page and the Cmd+K
// palette (the text twin of the wake word — same kernel behind both).
// Owns the session id, the WebSocket token stream, kernel state, the message
// log, and the confirmation flow. UI is the caller's concern.
export function useOsAgent() {
  const [messages, setMessages] = useState([]); // {role:'user'|'agent'|'system', text}
  const [streaming, setStreaming] = useState('');
  const [actions, setActions] = useState([]);   // pending confirmation cards
  const [kernelState, setKernelState] = useState('idle');
  const [busy, setBusy] = useState(false);
  const sessionRef = useRef(null);
  const streamRef = useRef('');

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    let closed = false;
    function connect() {
      ws = new WebSocket(`${proto}://${location.host}/api/os/ws`);
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.session_id && sessionRef.current && msg.session_id !== sessionRef.current) return;
        if (msg.type === 'agent.token') {
          streamRef.current += msg.text;
          setStreaming(streamRef.current);
        } else if (msg.type === 'agent.state') {
          setKernelState(msg.state);
        }
      };
      ws.onclose = () => { if (!closed) setTimeout(connect, 2000); };
    }
    connect();
    return () => { closed = true; ws?.close(); };
  }, []);

  const finishStream = useCallback(() => { streamRef.current = ''; setStreaming(''); }, []);

  const handleResult = useCallback((r) => {
    if (r.session_id) sessionRef.current = r.session_id;
    if (r.status === 'done' || r.status === 'refused') {
      finishStream();
      setMessages((m) => [...m, { role: 'agent', text: r.text || '(no reply)' }]);
      setActions([]);
    } else if (r.status === 'confirmation_required') {
      finishStream();
      setActions(r.actions || []);
    } else if (r.status === 'llm_unavailable' || r.status === 'error' || r.status === 'busy') {
      finishStream();
      setMessages((m) => [...m, { role: 'system', text: r.error || 'Something went wrong.' }]);
    }
  }, [finishStream]);

  const send = useCallback(async (text) => {
    const t = (text || '').trim();
    if (!t || busy) return;
    setMessages((m) => [...m, { role: 'user', text: t }]);
    setBusy(true);
    try {
      handleResult(await api.post('/os/agent/chat', { message: t, session_id: sessionRef.current }));
    } catch (e) {
      finishStream();
      setMessages((m) => [...m, { role: 'system', text: e.message }]);
    } finally {
      setBusy(false);
    }
  }, [busy, handleResult, finishStream]);

  const decide = useCallback(async (actionId, approve) => {
    setBusy(true);
    try {
      const r = await api.post('/os/agent/confirm', { session_id: sessionRef.current, action_id: actionId, approve });
      if (r.status === 'confirmation_required') setActions(r.actions || []);
      else handleResult(r);
    } catch (e) {
      setMessages((m) => [...m, { role: 'system', text: e.message }]);
      setActions([]);
    } finally {
      setBusy(false);
    }
  }, [handleResult]);

  const reset = useCallback(() => {
    setMessages([]); setActions([]); finishStream(); sessionRef.current = null;
  }, [finishStream]);

  return { messages, streaming, actions, kernelState, busy, send, decide, reset };
}
