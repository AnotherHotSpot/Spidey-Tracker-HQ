'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import ChipInput from './ChipInput';

const empty = { name: '', nickname: '', how_met: '', location: '', phone: '', email: '', tags: '', traits: '', birthday: '', notes: '' };

const TRAIT_SUGGESTIONS = [
  'giving person', 'generous', 'gold digger', 'ex-lover', 'ex-friend', 'loyal', 'flaky',
  'reliable', 'trustworthy', 'secretive', 'gossip', 'connector', 'mentor', 'funny',
  'introvert', 'extrovert', 'night owl', 'early bird', 'foodie', 'gym rat', 'competitive',
  'chill', 'ambitious', 'moody', 'honest', 'high-maintenance', 'party animal', 'homebody',
  'drinker', 'non-drinker', 'smoker', 'religious', 'political', 'married', 'has kids',
  'entrepreneur', 'student', 'good listener', 'always busy', 'owes me money', 'i owe them',
];

export default function PersonForm({ person, onSaved, onClose, onDeleted }) {
  const [f, setF] = useState(() => ({ ...empty, ...(person || {}) }));
  const [err, setErr] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function save() {
    if (!f.name.trim()) return setErr('Name is required.');
    setSaving(true);
    setErr(null);
    try {
      const saved = person ? await api.patch(`/people/${person.id}`, f) : await api.post('/people', f);
      onSaved(saved);
    } catch (e) {
      setErr(e.message);
      setSaving(false);
    }
  }
  async function remove() {
    if (!confirm(`Delete ${person.name} and all their notes & connections?`)) return;
    await api.del(`/people/${person.id}`);
    onDeleted();
  }

  return (
    <div className="form">
      {err && <div className="form-err">{err}</div>}
      <div className="field-row">
        <label className="field">
          <span>Name *</span>
          <Input value={f.name} onChange={set('name')} placeholder="Jordan Lee" />
        </label>
        <label className="field">
          <span>Nickname</span>
          <Input value={f.nickname || ''} onChange={set('nickname')} />
        </label>
      </div>
      <div className="field-row">
        <label className="field">
          <span>How we met</span>
          <Input value={f.how_met || ''} onChange={set('how_met')} placeholder="CTF meetup, spring 2026" />
        </label>
        <label className="field">
          <span>Birthday</span>
          <Input type="date" value={f.birthday || ''} onChange={set('birthday')} />
        </label>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Location</span>
          <Input list="dl-locations" value={f.location || ''} onChange={set('location')} />
        </label>
        <label className="field">
          <span>Tags</span>
          <ChipInput value={f.tags} onChange={(v) => setF({ ...f, tags: v })} suggestions={['friend', 'family', 'work', 'school', 'gym', 'security']} placeholder="friend, security…" />
        </label>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Phone</span>
          <Input value={f.phone || ''} onChange={set('phone')} />
        </label>
        <label className="field">
          <span>Email</span>
          <Input value={f.email || ''} onChange={set('email')} />
        </label>
      </div>
      <label className="field">
        <span>Personality & relationship traits</span>
        <ChipInput
          value={f.traits}
          onChange={(v) => setF({ ...f, traits: v })}
          suggestions={TRAIT_SUGGESTIONS}
          placeholder="giving person, ex-lover, gold digger…"
        />
      </label>
      <label className="field">
        <span>Profile notes (personal bio)</span>
        <Textarea rows={3} value={f.notes || ''} onChange={set('notes')} placeholder="Interests, kids' names, history, anything worth remembering…" />
      </label>
      <div className="form-actions">
        {person && <Button variant="destructive" onClick={remove} type="button">Delete</Button>}
        <span className="spacer" />
        <Button variant="ghost" onClick={onClose} type="button">Cancel</Button>
        <Button onClick={save} disabled={saving} type="button">
          {saving ? 'Saving…' : person ? 'Save' : 'Add person'}
        </Button>
      </div>
    </div>
  );
}
