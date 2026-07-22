'use client';

import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/api';
import './os.css';

// Activity dashboard — HQ/OS runs on your Claude subscription, so there is no
// per-call billing and no spend cap. This shows plain usage: calls, tokens,
// cache efficiency, latency, and your busiest conversations. No money.

const num = (n) => Number(n || 0).toLocaleString();
const kt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : num(n));
const ms = (n) => (n == null ? '—' : n >= 10000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`);

export default function OsUsage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);

  useEffect(() => {
    api.get(`/os/usage/summary?days=${days}`).then(setData).catch((e) => setErr(e.message));
  }, [days]);

  if (err) return <section className="os-page"><div className="os-note">{err}</div></section>;
  if (!data) return <section className="os-page"><div className="os-empty">loading…</div></section>;

  const { totals } = data;
  const promptTok = totals.input_tokens + totals.cache_read + totals.cache_write;
  const maxDay = Math.max(...data.daily.map((d) => d.tokens), 1);

  return (
    <section className="os-page">
      <header className="os-head">
        <h1 className="os-title">HQ<span>/OS</span> <span className="os-sub">activity</span></h1>
        <div className="os-status">
          <span className="os-pill ok">{data.billing === 'subscription' ? 'CLAUDE SUBSCRIPTION · NO CAP' : 'API KEY'}</span>
          {[7, 30, 90].map((d) => (
            <button key={d} className={`os-btn tiny ${d === days ? 'go' : ''}`} onClick={() => setDays(d)}>{d}d</button>
          ))}
        </div>
      </header>

      <div className="os-tiles">
        <div className="os-tile"><div className="os-tile-k">calls · {days}d</div><div className="os-tile-v">{num(totals.calls)}</div></div>
        <div className="os-tile"><div className="os-tile-k">tokens in / out</div><div className="os-tile-v">{kt(promptTok)} / {kt(totals.output_tokens)}</div></div>
        <div className="os-tile"><div className="os-tile-k">cache hit rate</div><div className="os-tile-v">{Math.round(totals.cache_hit_rate * 100)}%</div></div>
        <div className="os-tile"><div className="os-tile-k">latency p50 / p95</div><div className="os-tile-v">{ms(data.latency.p50)} / {ms(data.latency.p95)}</div></div>
        <div className="os-tile"><div className="os-tile-k">cache reads</div><div className="os-tile-v">{kt(totals.cache_read)}</div></div>
        <div className="os-tile"><div className="os-tile-k">conversations</div><div className="os-tile-v">{num(data.sessions.length)}</div></div>
      </div>

      <div className="os-grid">
        <Card className="os-block">
          <div className="os-events-head"><span>tokens by day</span></div>
          <div className="os-bars">
            {data.daily.length === 0 && <div className="os-empty">no calls in this window</div>}
            {data.daily.map((d) => (
              <div key={d.date} className="os-bar-row" title={`${d.date} · ${num(d.tokens)} tokens · ${d.calls} calls`}>
                <span className="os-bar-label">{d.date.slice(5)}</span>
                <div className="os-bar-track">
                  <div className="os-bar-fill" style={{ width: `${Math.max(2, (d.tokens / maxDay) * 100)}%` }} />
                </div>
                <span className="os-bar-val">{kt(d.tokens)}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="os-block">
          <div className="os-events-head"><span>by purpose</span></div>
          <table className="os-table">
            <tbody>
              {data.by_purpose.map((p) => (
                <tr key={p.purpose}>
                  <td>{p.purpose}</td>
                  <td className="r">{num(p.calls)} calls</td>
                  <td className="r">{kt(p.tokens)} tok</td>
                </tr>
              ))}
              {data.by_purpose.length === 0 && <tr><td className="os-empty">nothing yet</td></tr>}
            </tbody>
          </table>

          <div className="os-events-head"><span>busiest conversations</span></div>
          <table className="os-table">
            <tbody>
              {data.sessions.map((s) => (
                <tr key={s.session_id} title={s.session_id}>
                  <td>{String(s.started).slice(5, 16)}</td>
                  <td className="r">{num(s.calls)} turns</td>
                  <td className="r">{kt(s.tokens)} tok</td>
                </tr>
              ))}
              {data.sessions.length === 0 && <tr><td className="os-empty">no conversations yet</td></tr>}
            </tbody>
          </table>
        </Card>
      </div>
    </section>
  );
}
