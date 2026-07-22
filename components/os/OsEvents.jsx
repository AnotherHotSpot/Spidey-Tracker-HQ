'use client';

import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import './os.css';

// /os/events — the raw, filterable event log. Terminal aesthetic, monospace,
// dense. This is the debugger for the whole OS: every task, distillation,
// tool call, voice transcript, and brain change lands here.
export default function OsEvents() {
  // react-router's useSearchParams returned a [params, setParams] pair; Next's
  // is read-only, so writes go through the router instead. Same URL contract —
  // the filters stay shareable/bookmarkable exactly as before.
  const params = useSearchParams();
  const router = useRouter();
  const [events, setEvents] = useState([]);
  const [sources, setSources] = useState([]);
  const [expanded, setExpanded] = useState(null);
  const [live, setLive] = useState(false);
  const [offset, setOffset] = useState(0);
  const timer = useRef(null);

  const source = params.get('source') || '';
  const kind = params.get('kind') || '';
  const actor = params.get('actor') || '';
  const ids = params.get('ids') || '';

  useEffect(() => { api.get('/os/events/sources').then((r) => setSources(r.sources)).catch(() => {}); }, []);

  const load = () => {
    const qs = new URLSearchParams({ limit: '100', offset: String(offset) });
    if (source) qs.set('source', source);
    if (kind) qs.set('kind', kind);
    if (actor) qs.set('actor', actor);
    if (ids) qs.set('ids', ids);
    api.get(`/os/events?${qs}`).then((r) => setEvents(r.events)).catch(() => {});
  };
  useEffect(load, [source, kind, actor, ids, offset]);

  useEffect(() => {
    clearInterval(timer.current);
    if (live && !ids) timer.current = setInterval(load, 2500);
    return () => clearInterval(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, source, kind, actor, ids, offset]);

  const setFilter = (k, v) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setOffset(0);
    // scroll: false — this is a filter change on a dense log, not a navigation;
    // yanking the user back to the top would lose their place.
    router.push(`/os/events${next.toString() ? `?${next}` : ''}`, { scroll: false });
  };

  return (
    <section className="os-page">
      <header className="os-head">
        <h1 className="os-title">HQ<span>/OS</span> <span className="os-sub">events</span></h1>
        <div className="os-status">
          <button className={`os-btn tiny ${live ? 'go' : ''}`} onClick={() => setLive((v) => !v)}>
            {live ? '● live' : 'live'}
          </button>
        </div>
      </header>

      {ids && (
        <div className="os-note" style={{ color: 'var(--os-teal-2)', borderColor: 'rgba(45,212,191,.4)' }}>
          Showing {events.length} event(s) cited as evidence · <button className="os-btn tiny" onClick={() => setFilter('ids', '')}>clear</button>
        </div>
      )}

      <div className="ev-filters">
        <select className="ev-input" value={source} onChange={(e) => setFilter('source', e.target.value)}>
          <option value="">all sources</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <input className="ev-input" placeholder="kind prefix, e.g. task." value={kind} onChange={(e) => setFilter('kind', e.target.value)} />
        <select className="ev-input" value={actor} onChange={(e) => setFilter('actor', e.target.value)}>
          <option value="">any actor</option>
          {['user', 'agent', 'system', 'scheduler'].map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        {(source || kind || actor) && <button className="os-btn tiny" onClick={() => { setOffset(0); router.push('/os/events', { scroll: false }); }}>reset</button>}
      </div>

      <Card className="ev-log">
        {events.map((e) => (
          <div key={e.id}>
            <div className="ev-row" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
              <span className="ev-id">e:{e.id}</span>
              <span className="ev-ts">{String(e.ts).slice(0, 19)}</span>
              <span className={`os-event-actor ${e.actor}`}>{e.actor}</span>
              <span className="ev-src">{e.source}</span>
              <span className="ev-kind">{e.kind}</span>
              {e.ref_type && <span className="ev-ref">{e.ref_type}:{e.ref_id}</span>}
            </div>
            {expanded === e.id && e.payload_json && (
              <pre className="ev-payload">{prettyJson(e.payload_json)}</pre>
            )}
          </div>
        ))}
        {events.length === 0 && <div className="os-empty" style={{ padding: 16 }}>no matching events</div>}
      </Card>

      {!ids && (
        <div className="ev-pager">
          <button className="os-btn tiny" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>← newer</button>
          <span className="ev-page">offset {offset}</span>
          <button className="os-btn tiny" disabled={events.length < 100} onClick={() => setOffset(offset + 100)}>older →</button>
        </div>
      )}
    </section>
  );
}

function prettyJson(s) {
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; }
}
