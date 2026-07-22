'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useOsAgent } from './useOsAgent';
import './os.css';

// HQ/OS agent page: chat with streamed tokens, confirmation cards for mutate
// tools, kernel state, and a live os_events tail. The chat brain is the shared
// useOsAgent hook (also behind the Cmd+K palette). Navy/teal terminal skin.

const STATE_LABEL = {
  idle: 'IDLE',
  thinking: 'THINKING',
  awaiting_confirmation: 'AWAITING CONFIRM',
  offline: 'OFFLINE',
};

export default function OsPage() {
  const [health, setHealth] = useState(null);
  const [events, setEvents] = useState([]);
  const [input, setInput] = useState('');
  const logRef = useRef(null);
  const { messages, streaming, actions, kernelState, busy, send, decide } = useOsAgent();

  useEffect(() => {
    api.get('/os/health').then(setHealth).catch(() => setHealth({ ok: false }));
    refreshEvents();
  }, []);

  const refreshEvents = () =>
    api.get('/os/events?limit=30').then((r) => setEvents(r.events)).catch(() => {});

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight);
    refreshEvents();
  }, [messages, streaming, actions]);

  async function onSend() {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    await send(text);
  }

  const llmOk = health?.llm === 'configured';

  return (
    <section className="os-page">
      <header className="os-head">
        <h1 className="os-title">HQ<span>/OS</span></h1>
        <div className="os-status">
          <span className={`os-pill ${kernelState}`}>{STATE_LABEL[kernelState] || kernelState}</span>
          <span className={`os-pill ${llmOk ? 'ok' : 'warn'}`}>
            {llmOk ? `LLM ${health.model}` : 'LLM NOT CONFIGURED'}
          </span>
          <span className="os-pill dim">VAULT {health?.vault === 'configured' ? 'LINKED' : '—'}</span>
          <span className="os-pill dim">VOICE {health?.voice ? 'ON' : 'OFF'}</span>
        </div>
      </header>

      {!llmOk && health && (
        <div className="os-note">
          Add <code>ANTHROPIC_API_KEY=sk-ant-…</code> to <code>hq/.env</code> and restart HQ to
          wake the agent. Everything else in HQ keeps working without it.
        </div>
      )}

      <div className="os-grid">
        <div className="os-chat panel">
          <div className="os-log" ref={logRef}>
            {messages.length === 0 && !streaming && (
              <div className="os-empty">
                Ask about your day: <em>“what’s on my plate today”</em> ·{' '}
                <em>“add a task to email Dr. Modell”</em> · <em>“how’s my food budget”</em>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`os-msg ${m.role}`}>
                <span className="os-msg-who">{m.role === 'user' ? '>' : m.role === 'agent' ? 'hq' : '!'}</span>
                <span className="os-msg-text">{m.text}</span>
              </div>
            ))}
            {streaming && (
              <div className="os-msg agent">
                <span className="os-msg-who">hq</span>
                <span className="os-msg-text">{streaming}<span className="os-caret">▋</span></span>
              </div>
            )}
            {actions.map((a) => (
              <div key={a.id} className="os-confirm">
                <div className="os-confirm-tag">CONFIRM · {a.tool}</div>
                <div className="os-confirm-summary">{a.summary}</div>
                <div className="os-confirm-buttons">
                  <button className="os-btn go" disabled={busy} onClick={() => decide(a.id, true)}>
                    Do it
                  </button>
                  <button className="os-btn no" disabled={busy} onClick={() => decide(a.id, false)}>
                    Cancel
                  </button>
                </div>
              </div>
            ))}
          </div>
          <form
            className="os-inputrow"
            onSubmit={(e) => { e.preventDefault(); onSend(); }}
          >
            <input
              className="os-input"
              value={input}
              disabled={busy || actions.length > 0}
              placeholder={actions.length ? 'resolve the confirmation above…' : 'talk to HQ…'}
              onChange={(e) => setInput(e.target.value)}
              autoFocus
            />
            <button className="os-btn go" disabled={busy || !input.trim() || actions.length > 0}>
              {busy ? '…' : 'Send'}
            </button>
          </form>
        </div>

        <div className="os-events panel">
          <div className="os-events-head">
            <span>os_events</span>
            <button className="os-btn tiny" onClick={refreshEvents}>refresh</button>
          </div>
          <div className="os-events-list">
            {events.map((e) => (
              <div key={e.id} className="os-event">
                <span className="os-event-ts">{String(e.ts).slice(5, 19)}</span>
                <span className={`os-event-actor ${e.actor}`}>{e.actor}</span>
                <span className="os-event-kind">{e.kind}</span>
              </div>
            ))}
            {events.length === 0 && <div className="os-empty">no events yet — use HQ and watch this fill</div>}
          </div>
        </div>
      </div>
    </section>
  );
}
