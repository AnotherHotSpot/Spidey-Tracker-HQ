'use client';

import { useState, useRef, useEffect } from 'react';
import { Input } from '@/components/ui/input';
import { avatarColor, initials } from '@/lib/people';

// Type-to-search person selector (replaces a long <select> dropdown).
export default function PersonPicker({ people, value, onChange, placeholder = 'Search a person…' }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const selected = people.find((p) => String(p.id) === String(value));

  useEffect(() => {
    const onDoc = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, []);

  if (selected) {
    return (
      <div className="picker">
        <span className="picker-chip">
          <span className="avatar sm" style={{ background: avatarColor(selected.name) }}>{initials(selected.name)}</span>
          {selected.name}
          <button type="button" onClick={() => { onChange(''); setQ(''); }} aria-label="clear">×</button>
        </span>
      </div>
    );
  }

  const filtered = people
    .filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 10);

  return (
    <div className="picker" ref={ref}>
      <Input
        placeholder={placeholder}
        value={q}
        spellCheck={false}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
      />
      {open && q.trim() && (
        <div className="picker-menu">
          {filtered.length === 0 ? (
            <div className="picker-empty">No matches</div>
          ) : (
            filtered.map((p) => (
              <div
                key={p.id}
                className="picker-item"
                onClick={() => { onChange(String(p.id)); setOpen(false); setQ(''); }}
              >
                <span className="avatar sm" style={{ background: avatarColor(p.name) }}>{initials(p.name)}</span>
                {p.name}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
