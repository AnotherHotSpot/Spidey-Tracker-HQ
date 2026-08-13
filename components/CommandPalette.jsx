'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { useOsAgent } from '@/components/os/useOsAgent';
import { devTabsOn } from '@/lib/devtabs';
import { useAgentEnabled } from '@/lib/agentmode';
import '@/components/os/os.css';

// Labels people still type ("habits", "people") stay in the list even though
// those pages are gone — they resolve to the page that absorbed them, which is
// the whole reason a palette beats a sidebar.
const NAV = [
  ['Today', '/'], ['Calendar', '/calendar'], ['Classes', '/classes'],
  ['Tasks', '/tasks'], ['Budget', '/budget'],
  ['Progress · Goals & Habits', '/goals'], ['Insights · Weekly Review', '/insights'],
  ['Contacts · Spidey Map', '/osiris'],
  ['Resume', '/resume'], ['Internships', '/internships'],
  ['Settings', '/settings'],
];
// Destinations that only exist when the AI is on (lite mode drops them, along
// with the "Ask HQ" row — see useAgentEnabled below).
const AI_NAV = [
  ['Spidey', '/jarvis'],
];
// Developer destinations only surface in the palette when the toggle is on.
const DEV_NAV = [
  ['HQ/OS Agent', '/os'], ['Brain', '/os/brain'], ['Usage', '/os/usage'], ['Events', '/os/events'],
];

// Global launcher: Ctrl/Cmd-K. Jump to a page, search records, quick-add — or
// "Ask HQ" to talk to the agent kernel inline (the text twin of the wake word,
// same kernel behind both).
export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [sel, setSel] = useState(0);
  const [agentMode, setAgentMode] = useState(false);
  const router = useRouter();
  const nav = (to) => router.push(to);
  const inputRef = useRef(null);
  const logRef = useRef(null);
  const agent = useOsAgent();
  const agentOn = useAgentEnabled();

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === 'Escape') { setOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) { setQ(''); setResults(null); setSel(0); setAgentMode(false); setTimeout(() => inputRef.current?.focus(), 30); }
  }, [open]);

  useEffect(() => {
    if (agentMode || !q.trim()) { setResults(null); return; }
    const ctrl = new AbortController();
    const id = setTimeout(() => api.get(`/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal }).then(setResults).catch(() => {}), 180);
    // Cancel the pending debounce AND any in-flight request (see QuickAdd).
    return () => { clearTimeout(id); ctrl.abort(); };
  }, [q, agentMode]);

  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); },
    [agent.messages, agent.streaming, agent.actions]);

  function go(to) { setOpen(false); nav(to); }
  async function doAdd() {
    try {
      const r = await api.post('/quickadd', { text: q });
      setOpen(false);
      nav({ expense: '/budget', class: '/classes', task: '/tasks', event: '/calendar' }[r.kind] || '/');
    } catch (e) { alert(e.message); }
  }
  function askAgent() {
    const text = q.trim();
    if (!text) return;
    setAgentMode(true);
    setQ('');
    agent.send(text);
  }

  const navItems = [...NAV, ...(agentOn ? AI_NAV : []), ...(agentOn && devTabsOn() ? DEV_NAV : [])]
    .filter(([label]) => !q.trim() || label.toLowerCase().includes(q.toLowerCase()))
    .map(([label, to]) => ({ type: 'Go', label, run: () => go(to) }));
  const searchItems = [];
  if (results) {
    results.people?.forEach((p) => searchItems.push({ type: 'Contacts', label: p.name, run: () => go('/osiris') }));
    results.classes?.forEach((c) => searchItems.push({ type: 'Classes', label: c.name, run: () => go('/classes') }));
    results.events?.forEach((e) => searchItems.push({ type: 'Events', label: e.title, run: () => go('/calendar') }));
    results.tasks?.forEach((t) => searchItems.push({ type: 'Tasks', label: t.title, run: () => go('/tasks') }));
    results.transactions?.forEach((t) => searchItems.push({ type: 'Budget', label: `${t.category} · ${t.note || ''}`, run: () => go('/budget') }));
  }
  const askItem = agentOn && q.trim() ? [{ type: 'Ask HQ V1', label: `Ask HQ V1: “${q}”`, run: askAgent, ask: true }] : [];
  const addItem = q.trim() ? [{ type: 'Add', label: `Add “${q}”`, run: doAdd, add: true }] : [];
  const items = agentMode ? [] : [...askItem, ...addItem, ...navItems, ...searchItems];

  function onInputKey(e) {
    if (agentMode) return; // agent mode: Enter submits via the form
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); items[sel]?.run(); }
  }

  if (!open) return null;
  return (
    <div className="cmdk-backdrop" onClick={() => setOpen(false)}>
      <div className="cmdk os-page" onClick={(e) => e.stopPropagation()}>
        <form onSubmit={(e) => { e.preventDefault(); if (agentMode) { const t = q.trim(); if (t) { setQ(''); agent.send(t); } } }}>
          <input
            ref={inputRef}
            value={q}
            placeholder={agentMode
              ? 'talk to HQ V1…'
              : (agentOn ? 'Search, jump, add, or Ask HQ V1…' : 'Search, jump, or add…')}
            disabled={agentMode && (agent.busy || agent.actions.length > 0)}
            onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={onInputKey}
          />
        </form>

        {agentMode ? (
          <div className="cmdk-agent os-log" ref={logRef}>
            {agent.messages.map((m, i) => (
              <div key={i} className={`os-msg ${m.role}`}>
                <span className="os-msg-who">{m.role === 'user' ? '>' : m.role === 'agent' ? 'hq' : '!'}</span>
                <span className="os-msg-text">{m.text}</span>
              </div>
            ))}
            {agent.streaming && (
              <div className="os-msg agent">
                <span className="os-msg-who">hq</span>
                <span className="os-msg-text">{agent.streaming}<span className="os-caret">▋</span></span>
              </div>
            )}
            {agent.actions.map((a) => (
              <div key={a.id} className="os-confirm">
                <div className="os-confirm-tag">CONFIRM · {a.tool}</div>
                <div className="os-confirm-summary">{a.summary}</div>
                <div className="os-confirm-buttons">
                  <button className="os-btn go" disabled={agent.busy} onClick={() => agent.decide(a.id, true)}>Do it</button>
                  <button className="os-btn no" disabled={agent.busy} onClick={() => agent.decide(a.id, false)}>Cancel</button>
                </div>
              </div>
            ))}
            {agent.busy && !agent.streaming && <div className="os-empty">thinking…</div>}
          </div>
        ) : (
          <div className="cmdk-list">
            {items.length === 0 && <div className="cmdk-item">No matches</div>}
            {items.map((it, i) => (
              <div
                key={i}
                className={'cmdk-item' + (i === sel ? ' sel' : '') + (it.ask ? ' cmdk-ask' : '')}
                onMouseEnter={() => setSel(i)}
                onClick={() => it.run()}
              >
                {it.ask ? '✦ ' : it.add ? '＋ ' : ''}{it.label}
                <span className="k">{it.type}</span>
              </div>
            ))}
          </div>
        )}
        <div className="cmdk-hint">
          {agentMode
            ? 'chatting with HQ V1 · esc close'
            : `↑↓ navigate · ↵ select${agentOn ? ' · ✦ Ask HQ V1' : ''} · esc close`}
        </div>
      </div>
    </div>
  );
}
