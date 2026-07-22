'use client';

import { useState, useId } from 'react';
import { Input } from '@/components/ui/input';
import { splitList } from '@/lib/people';

// Comma-list editor rendered as removable chips + a typeahead. `value` is a
// comma-separated string; `onChange` receives the updated string.
export default function ChipInput({ value, onChange, suggestions = [], placeholder }) {
  const items = splitList(value);
  const [text, setText] = useState('');
  const listId = useId();

  function add(v) {
    const t = (v ?? text).trim().replace(/,$/, '');
    if (t && !items.includes(t)) onChange([...items, t].join(', '));
    setText('');
  }
  function remove(it) {
    onChange(items.filter((x) => x !== it).join(', '));
  }

  return (
    <div className="chip-input">
      {items.length > 0 && (
        <div className="chips">
          {items.map((it) => (
            <span key={it} className="chip-tag">
              {it}
              <button type="button" onClick={() => remove(it)} aria-label={`remove ${it}`}>×</button>
            </span>
          ))}
        </div>
      )}
      <Input
        list={listId}
        value={text}
        placeholder={placeholder || 'Type and press Enter…'}
        onChange={(e) => {
          const v = e.target.value;
          if (suggestions.includes(v)) add(v);
          else setText(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
          else if (e.key === 'Backspace' && !text && items.length) remove(items[items.length - 1]);
        }}
        onBlur={() => text && add()}
      />
      <datalist id={listId}>
        {suggestions.filter((s) => !items.includes(s)).map((s) => <option key={s} value={s} />)}
      </datalist>
    </div>
  );
}
