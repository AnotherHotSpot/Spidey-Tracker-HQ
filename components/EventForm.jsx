'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';

const CATEGORIES = ['personal', 'medical', 'academic', 'work'];

function splitDT(dt) {
  if (!dt) return ['', ''];
  return [dt.slice(0, 10), dt.slice(11, 16)];
}

export default function EventForm({ event, date, onSaved, onClose, onDeleted }) {
  const [d0, t0] = splitDT(event?.datetime_start);
  const [, t1] = splitDT(event?.datetime_end);
  const [f, setF] = useState({
    title: event?.title || '',
    date: d0 || date || '',
    start: t0 || '',
    end: t1 || '',
    location: event?.location || '',
    category: event?.category || 'personal',
    notes: event?.notes || '',
    reminder_lead: event?.reminder_lead ?? 30,
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setV = (k) => (v) => setF({ ...f, [k]: v });

  async function save() {
    if (!f.title.trim()) return setErr('Title is required.');
    if (!f.date) return setErr('Date is required.');
    setSaving(true);
    setErr(null);
    const payload = {
      title: f.title,
      datetime_start: `${f.date} ${f.start || '00:00'}`,
      datetime_end: f.end ? `${f.date} ${f.end}` : null,
      location: f.location,
      category: f.category,
      notes: f.notes,
      reminder_lead: Number(f.reminder_lead) || 0,
    };
    try {
      if (event) await api.patch(`/events/${event.id}`, payload);
      else await api.post('/events', payload);
      onSaved();
    } catch (e) {
      setErr(e.message);
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete "${event.title}"?`)) return;
    await api.del(`/events/${event.id}`);
    onDeleted();
  }

  return (
    <div className="form">
      {err && <div className="form-err">{err}</div>}

      <label className="field">
        <span>Title *</span>
        <Input value={f.title} onChange={set('title')} placeholder="Dentist cleaning" />
      </label>

      <div className="field-row">
        <label className="field">
          <span>Date *</span>
          <Input type="date" value={f.date} onChange={set('date')} />
        </label>
        <label className="field">
          <span>Start</span>
          <Input type="time" value={f.start} onChange={set('start')} />
        </label>
        <label className="field">
          <span>End</span>
          <Input type="time" value={f.end} onChange={set('end')} />
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Location / link</span>
          <Input list="dl-locations" value={f.location} onChange={set('location')} placeholder="Downtown Dental / Zoom URL" />
        </label>
        <label className="field">
          <span>Category</span>
          <Select value={f.category} onValueChange={setV('category')}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c[0].toUpperCase() + c.slice(1)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>

      <label className="field">
        <span>Notes</span>
        <Textarea rows={2} value={f.notes} onChange={set('notes')} />
      </label>

      <label className="field">
        <span>Reminder lead (min before)</span>
        <Input type="number" value={f.reminder_lead} onChange={set('reminder_lead')} />
      </label>

      <div className="form-actions">
        {event && (
          <Button variant="destructive" onClick={remove} type="button">
            Delete
          </Button>
        )}
        <span className="spacer" />
        <Button variant="ghost" onClick={onClose} type="button">
          Cancel
        </Button>
        <Button onClick={save} disabled={saving} type="button">
          {saving ? 'Saving…' : event ? 'Save changes' : 'Add appointment'}
        </Button>
      </div>
    </div>
  );
}
