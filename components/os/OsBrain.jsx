'use client';

import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import './os.css';

// /os/brain — browse what HQ has learned: facts + patterns with confidence
// bars and evidence links, a review queue for low-confidence proposals, the
// drift-violation log, and the retired beliefs. Agree/disagree on patterns
// feeds falsifiability; approve/reject on proposals teaches the distiller.

const pct = (c) => `${Math.round(c * 100)}%`;
const Bar = ({ c }) => (
  <span className="brain-bar" title={pct(c)}>
    <span className="brain-bar-fill" style={{ width: pct(c) }} />
  </span>
);

function EvidenceTag({ ids }) {
  const router = useRouter();
  const nav = (to) => router.push(to);
  if (!ids?.length) return null;
  return (
    <span
      className="brain-ev brain-ev-link"
      title="Jump to the source events"
      onClick={(e) => { e.stopPropagation(); nav(`/os/events?ids=${ids.join(',')}`); }}
    >
      e:{ids.join(' e:')}
    </span>
  );
}

export default function OsBrain() {
  const [tab, setTab] = useState('memory');
  const [brain, setBrain] = useState(null);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');

  const load = () => {
    api.get('/os/brain').then(setBrain).catch(() => {});
    api.get('/os/brain/review').then(setReview).catch(() => {});
  };
  useEffect(load, []);

  async function distill() {
    setBusy(true); setFlash('Distilling…');
    try {
      const r = await api.post('/os/brain/distill', {});
      setFlash(r.error ? `Error: ${r.error}` :
        `Run ${r.run_id}: ${r.event_count} events → ${r.proposed} proposed, ${r.applied} applied, ${r.queued} queued, ${r.violations} blocked`);
      load();
    } catch (e) { setFlash(e.message); }
    finally { setBusy(false); }
  }

  async function judge(id, agree) {
    const r = await api.post(`/os/brain/pattern/${id}/judge`, { agree });
    if (r.ok) setFlash(`Pattern ${agree ? 'confirmed' : 'disagreed'}: ${pct(r.confidence_before)} → ${pct(r.confidence_after)}${r.status === 'retired' ? ' (retired)' : ''}`);
    load();
  }
  async function resolve(id, approve) {
    await api.post(`/os/brain/review/${id}/${approve ? 'approve' : 'reject'}`, {});
    load();
  }

  if (!brain) return <section className="os-page"><div className="os-empty">loading…</div></section>;
  const s = brain.stats;

  return (
    <section className="os-page">
      <header className="os-head">
        <h1 className="os-title">HQ<span>/OS</span> <span className="os-sub">brain</span></h1>
        <div className="os-status">
          <span className="os-pill dim">{s.facts} facts</span>
          <span className="os-pill dim">{s.patterns} patterns</span>
          {s.pending_diffs > 0 && <span className="os-pill warn">{s.pending_diffs} to review</span>}
          {s.violations > 0 && <span className="os-pill warn">{s.violations} blocked</span>}
          <button className="os-btn tiny go" disabled={busy} onClick={distill}>{busy ? '…' : 'Distill now'}</button>
        </div>
      </header>

      {flash && <div className="os-note" style={{ color: 'var(--os-teal-2)', borderColor: 'rgba(45,212,191,.4)' }}>{flash}</div>}

      <div className="os-status" style={{ marginBottom: 12 }}>
        {['memory', 'review', 'blocked', 'retired'].map((t) => (
          <button key={t} className={`os-btn tiny ${t === tab ? 'go' : ''}`} onClick={() => setTab(t)}>
            {t === 'review' ? `review${review?.pending?.length ? ` (${review.pending.length})` : ''}` : t}
          </button>
        ))}
      </div>

      {tab === 'memory' && (
        <div className="os-grid">
          <Card className="os-block">
            <div className="os-events-head"><span>facts</span></div>
            <div className="brain-list">
              {brain.facts.map((f) => (
                <div key={f.id} className="brain-item">
                  <div className="brain-text">{f.text}</div>
                  <div className="brain-meta">
                    <span className="brain-cat">{f.category}</span> {pct(f.confidence)} <EvidenceTag ids={f.evidence} />
                  </div>
                </div>
              ))}
              {!brain.facts.length && <div className="os-empty">No facts yet — run a distillation.</div>}
            </div>
          </Card>
          <Card className="os-block">
            <div className="os-events-head"><span>patterns (falsifiable)</span></div>
            <div className="brain-list">
              {brain.patterns.map((p) => (
                <div key={p.id} className="brain-item">
                  <div className="brain-text">{p.text}</div>
                  <div className="brain-meta">
                    <Bar c={p.confidence} /> {pct(p.confidence)} · +{p.support}/−{p.contradiction} <EvidenceTag ids={p.evidence} />
                  </div>
                  <div className="brain-judge">
                    <button className="os-btn tiny" onClick={() => judge(p.id, true)}>✓ true</button>
                    <button className="os-btn tiny no" onClick={() => judge(p.id, false)}>✗ wrong</button>
                  </div>
                </div>
              ))}
              {!brain.patterns.length && <div className="os-empty">No patterns yet.</div>}
            </div>
          </Card>
        </div>
      )}

      {tab === 'review' && (
        <Card className="os-block">
          <div className="os-events-head"><span>proposals awaiting your call (below {Math.round(0.7 * 100)}% confidence)</span></div>
          <div className="brain-list">
            {review?.pending?.map((d) => (
              <div key={d.id} className="brain-item">
                <div className="brain-text"><span className="brain-cat">{d.op}</span> {d.text || `#${d.target_id}`}</div>
                <div className="brain-meta">{d.category} · {pct(d.confidence)} · {d.rationale}</div>
                <div className="brain-judge">
                  <button className="os-btn tiny go" onClick={() => resolve(d.id, true)}>approve</button>
                  <button className="os-btn tiny no" onClick={() => resolve(d.id, false)}>reject</button>
                </div>
              </div>
            ))}
            {!review?.pending?.length && <div className="os-empty">Nothing to review.</div>}
          </div>
        </Card>
      )}

      {tab === 'blocked' && (
        <Card className="os-block">
          <div className="os-events-head"><span>blocked by the drift guard</span></div>
          <div className="brain-list">
            {review?.violations?.map((v) => (
              <div key={v.id} className="brain-item">
                <div className="brain-text">{v.text || v.op}</div>
                <div className="brain-meta" style={{ color: 'var(--os-warn)' }}>{v.reason} · {v.created_at?.slice(5, 16)}</div>
              </div>
            ))}
            {!review?.violations?.length && <div className="os-empty">Nothing blocked — the drift guard has had nothing to catch.</div>}
          </div>
        </Card>
      )}

      {tab === 'retired' && (
        <Card className="os-block">
          <div className="os-events-head"><span>what HQ used to believe</span></div>
          <div className="brain-list">
            {[...(brain.retired.patterns || []), ...(brain.retired.facts || [])].map((r) => (
              <div key={`${r.text}-${r.retired_at}`} className="brain-item">
                <div className="brain-text" style={{ textDecoration: 'line-through', opacity: 0.7 }}>{r.text}</div>
                <div className="brain-meta">retired {r.retired_at?.slice(5, 16)} · final {pct(r.confidence)} <EvidenceTag ids={r.evidence} /></div>
              </div>
            ))}
            {!brain.retired.patterns?.length && !brain.retired.facts?.length && <div className="os-empty">Nothing retired yet.</div>}
          </div>
        </Card>
      )}
    </section>
  );
}
