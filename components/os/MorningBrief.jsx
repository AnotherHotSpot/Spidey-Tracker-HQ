'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import './os.css';

// The morning brief — on first load of the day, HQ shows today's brief (its
// synthesis paragraph) and offers to write it to the vault. Shown at most once
// per day, gated in localStorage; dismissable. Nothing here writes without a
// click, and it stays quiet until the LLM is configured.
const KEY = 'hq_brief_shown';

export default function MorningBrief() {
  const [brief, setBrief] = useState(null);
  const [status, setStatus] = useState('');
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem(KEY) === today) return;
    // Only bother if the agent is actually configured.
    api.get('/os/health').then((h) => {
      if (h.llm !== 'configured') return;
      api.get('/os/brief/today').then((b) => {
        if (b && b.content) { setBrief(b); localStorage.setItem(KEY, today); }
      }).catch(() => {});
    }).catch(() => {});
  }, []);

  if (!brief || dismissed) return null;

  // The synthesis is the first non-heading paragraph of the brief body.
  const synthesis = extractSynthesis(brief.content);

  async function writeToVault() {
    setStatus('Writing…');
    try {
      const r = await api.post('/os/vault/brief/write', { date: brief.date });
      setStatus(r.path ? `Saved to ${r.path}` : (r.error || 'Done'));
    } catch (e) { setStatus(e.message); }
  }

  return (
    <div className="os-page brief-card">
      <div className="brief-head">
        <span className="brief-title">◆ Morning brief — {brief.date}</span>
        <button className="os-btn tiny" onClick={() => setDismissed(true)}>dismiss</button>
      </div>
      {synthesis && <p className="brief-synth">{synthesis}</p>}
      <div className="brief-actions">
        {status
          ? <span className="brief-status">{status}</span>
          : <button className="os-btn tiny go" onClick={writeToVault}>Write to vault</button>}
        <a className="os-btn tiny" href="/jarvis">ask Jarvis →</a>
      </div>
    </div>
  );
}

function extractSynthesis(md) {
  const body = md.replace(/^---[\s\S]*?---\n/, '');            // drop frontmatter
  for (const block of body.split(/\n\s*\n/)) {
    const t = block.trim();
    if (t && !t.startsWith('#') && !t.startsWith('##') && !t.startsWith('-') && !t.startsWith('*')) {
      return t;
    }
  }
  return null;
}
