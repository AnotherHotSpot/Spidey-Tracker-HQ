'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';

const COLORS = ['#ff6a3a', '#ffbf47', '#6ac2a0', '#7d9dff', '#c77dff', '#ff7d9c', '#8fd66b', '#ff9e3d'];

export default function GroupForm({ group, onSaved, onClose, onDeleted }) {
  const [f, setF] = useState(() => ({ name: '', description: '', color: COLORS[0], ...(group || {}) }));
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function save() {
    if (!f.name.trim()) return setErr('Name is required.');
    try {
      const saved = group ? await api.patch(`/groups/${group.id}`, f) : await api.post('/groups', f);
      onSaved(saved);
    } catch (e) { setErr(e.message); }
  }
  async function remove() {
    if (!confirm('Delete this group? The people stay — only the grouping is removed.')) return;
    await api.del(`/groups/${group.id}`);
    onDeleted();
  }

  return (
    <div className="form">
      {err && <div className="form-err">{err}</div>}
      <label className="field">
        <span>Group name *</span>
        <Input value={f.name} onChange={set('name')} placeholder="Work · Gym · College · Family" />
      </label>
      <label className="field">
        <span>Description</span>
        <Input value={f.description || ''} onChange={set('description')} placeholder="Where / how this group connects" />
      </label>
      <div className="field">
        <span>Color</span>
        <div className="swatches">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={'swatch' + (f.color === c ? ' on' : '')}
              style={{ background: c }}
              onClick={() => setF({ ...f, color: c })}
            />
          ))}
        </div>
      </div>
      <div className="form-actions">
        {group && <Button variant="destructive" onClick={remove} type="button">Delete</Button>}
        <span className="spacer" />
        <Button variant="ghost" onClick={onClose} type="button">Cancel</Button>
        <Button onClick={save} type="button">{group ? 'Save' : 'Create group'}</Button>
      </div>
    </div>
  );
}
