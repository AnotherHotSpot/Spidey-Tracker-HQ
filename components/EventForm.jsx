'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { addDays, parseYmd } from '@/lib/format';

const CATEGORIES = ['personal', 'medical', 'academic', 'work'];

function splitDT(dt) {
  if (!dt) return ['', ''];
  return [dt.slice(0, 10), dt.slice(11, 16)];
}

export default function EventForm({ event, date, time, onSaved, onClose, onDeleted }) {
  const [d0, t0] = splitDT(event?.datetime_start);
  const [d1, t1] = splitDT(event?.datetime_end);
  const [f, setF] = useState({
    title: event?.title || '',
    date: d0 || date || '',
    start: t0 || time || '',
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

  // How many days the stored end sits past the stored start. Editing used to
  // rebuild datetime_end from the START date alone, so opening and saving an
  // overnight or multi-day appointment silently dragged its end back.
  const endDayOffset = d0 && d1 && d1 !== d0
    ? Math.round((parseYmd(d1) - parseYmd(d0)) / 86400000)
    : 0;
  const overnight = Boolean(f.start && f.end && f.end <= f.start);

  async function save() {
    if (!f.title.trim()) return setErr('Title is required.');
    if (!f.date) return setErr('Date is required.');
    setSaving(true);
    setErr(null);
    // No start time = a genuinely timeless appointment: send a DATE-ONLY
    // datetime_start (the shape the agent's create_event already emits) so the
    // occurrence gets start_time NULL and lands in the all-day row. Forcing
    // '00:00' made every such appointment a midnight block, which the week
    // grid then clamped to the top of the day.
    const startDT = f.start ? `${f.date} ${f.start}` : f.date;
    // An end earlier than the start means it runs past midnight; keep an
    // existing multi-day span, otherwise roll one day.
    const endDate = f.end
      ? addDays(f.date, endDayOffset || (f.end <= f.start ? 1 : 0))
      : null;
    const payload = {
      title: f.title,
      datetime_start: startDT,
      datetime_end: f.end ? `${endDate} ${f.end}` : null,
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
    setSaving(true);
    setErr(null);
    try {
      await api.del(`/events/${event.id}`);
      onDeleted();
    } catch (e) {
      setErr(e.message);
      setSaving(false);
    }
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

      {!f.start && f.date && (
        <p className="note">No start time — this is saved as an all-day appointment.</p>
      )}
      {endDayOffset > 0 && (
        <p className="note">Ends {endDayOffset} day{endDayOffset === 1 ? '' : 's'} later — the span is kept when you save.</p>
      )}
      {!endDayOffset && overnight && (
        <p className="note">Ends after midnight — the end is saved on the following day.</p>
      )}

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
