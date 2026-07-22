'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';

// Command bar: type to search existing records, or press Enter to add a new one
// via the natural-language parser.
export default function QuickAdd() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [toast, setToast] = useState(null);
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const nav = (to) => router.push(to);
  const ref = useRef(null);

  useEffect(() => {
    if (!q.trim()) { setResults(null); return; }
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      api.get(`/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal }).then(setResults).catch(() => {});
    }, 200);
    // Cancel both the pending debounce AND any in-flight request, so a slow
    // earlier response can't overwrite results for newer input.
    return () => { clearTimeout(id); ctrl.abort(); };
  }, [q]);

  useEffect(() => {
    const onClick = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  async function add() {
    if (!q.trim()) return;
    try {
      const r = await api.post('/quickadd', { text: q });
      setToast(`✓ ${r.summary}`);
      setQ('');
      setResults(null);
      setOpen(false);
      setTimeout(() => setToast(null), 3500);
    } catch (e) {
      setToast('✕ ' + e.message);
    }
  }

  function go(path) {
    setOpen(false);
    setQ('');
    nav(path);
  }

  const hasResults =
    results && (results.classes.length || results.events.length || results.tasks.length || results.transactions.length);

  return (
    <div className="quickadd-wrap" ref={ref}>
      <input
        className="quick-add"
        placeholder='Search, or add — "dentist thursday 2pm", "spent 14 on lunch", "cs class MWF 10-11"'
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => e.key === 'Enter' && add()}
      />
      {toast && <span className="qa-toast">{toast}</span>}

      {open && q.trim() && (
        <div className="qa-panel">
          <button className="qa-add" onClick={add}>
            ＋ Add “{q}” <span className="muted">(press Enter)</span>
          </button>
          {hasResults ? (
            <div className="qa-results">
              {results.classes.map((c) => (
                <div key={'c' + c.id} className="qa-item" onClick={() => go('/classes')}>
                  <span className="tag tag-class">CLASS</span> {c.name}
                </div>
              ))}
              {results.events.map((e) => (
                <div key={'e' + e.id} className="qa-item" onClick={() => go('/calendar')}>
                  <span className="tag tag-event">EVENT</span> {e.title}
                  <span className="muted"> · {e.datetime_start?.slice(0, 10)}</span>
                </div>
              ))}
              {results.tasks.map((t) => (
                <div key={'t' + t.id} className="qa-item" onClick={() => go('/tasks')}>
                  <span className="tag">TASK</span> {t.title}
                </div>
              ))}
              {results.transactions.map((tx) => (
                <div key={'x' + tx.id} className="qa-item" onClick={() => go('/budget')}>
                  <span className="tag">$</span> {tx.category} · {tx.note}
                  <span className="muted"> {tx.date}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty" style={{ padding: '6px 10px' }}>No matches — Enter to add as new.</p>
          )}
        </div>
      )}
    </div>
  );
}
