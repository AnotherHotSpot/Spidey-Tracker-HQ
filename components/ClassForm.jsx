'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import { WEEK } from '@/lib/format';

const DAY_CODES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const empty = {
  name: '', location: '', days: [], start_time: '', end_time: '',
  term_start: '', term_end: '', professor_name: '', professor_email: '',
  syllabus_link: '', notes: '', email_mode: 'review', grace_minutes: 120,
  attendance_recipient: 'professor', custom_email: '',
};

export default function ClassForm({ cls, onSaved, onClose, onDeleted }) {
  const [f, setF] = useState(() =>
    cls
      ? { ...empty, ...cls, days: (cls.days || '').split(',').filter(Boolean) }
      : { ...empty }
  );
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setV = (k) => (v) => setF({ ...f, [k]: v });
  const toggleDay = (d) =>
    setF({
      ...f,
      days: f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d],
    });

  // Mirrors the server's validateClass so the problem is caught at the field
  // rather than as a 400 after a round trip. All of these used to save happily
  // and then generate zero meetings with nothing saying why.
  function localProblem() {
    if (f.term_start && f.term_end && f.term_end < f.term_start) {
      return 'Term end is before term start.';
    }
    if (f.start_time && f.end_time && f.end_time <= f.start_time) {
      return 'End time must be after start time.';
    }
    return null;
  }
  // Not an error — plenty of classes have no fixed schedule — but the empty
  // attendance record that follows needs explaining up front.
  const noMeetings = f.term_start && f.term_end && f.days.length === 0;

  async function save() {
    if (!f.name.trim()) return setErr('Name is required.');
    const problem = localProblem();
    if (problem) return setErr(problem);
    setSaving(true);
    setErr(null);
    try {
      const payload = { ...f, days: f.days.join(',') };
      if (cls) await api.patch(`/classes/${cls.id}`, payload);
      else await api.post('/classes', payload);
      onSaved();
    } catch (e) {
      setErr(e.message);
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete "${cls.name}" and all its occurrences?`)) return;
    setSaving(true);
    setErr(null);
    try {
      await api.del(`/classes/${cls.id}`);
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
        <span>Class name *</span>
        <Input value={f.name} onChange={set('name')} placeholder="CS 361 — Software Engineering" />
      </label>

      <div className="field-row">
        <label className="field">
          <span>Location</span>
          <Input list="dl-locations" value={f.location || ''} onChange={set('location')} placeholder="Kelley 1003" />
        </label>
      </div>

      <div className="field">
        <span>Meeting days</span>
        <div className="day-toggle">
          {DAY_CODES.map((d) => (
            <button
              type="button"
              key={d}
              className={'day-btn' + (f.days.includes(d) ? ' on' : '')}
              onClick={() => toggleDay(d)}
            >
              {d}
            </button>
          ))}
        </div>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Start time</span>
          <Input type="time" value={f.start_time || ''} onChange={set('start_time')} />
        </label>
        <label className="field">
          <span>End time</span>
          <Input type="time" value={f.end_time || ''} onChange={set('end_time')} />
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Term start</span>
          <Input type="date" value={f.term_start || ''} onChange={set('term_start')} />
        </label>
        <label className="field">
          <span>Term end</span>
          <Input type="date" value={f.term_end || ''} onChange={set('term_end')} />
        </label>
      </div>

      {noMeetings && (
        <p className="note">
          No meeting days selected — this class will have no meetings and an empty attendance record.
        </p>
      )}

      <div className="field-row">
        <label className="field">
          <span>Professor name</span>
          <Input value={f.professor_name || ''} onChange={set('professor_name')} />
        </label>
        <label className="field">
          <span>Professor email</span>
          <Input value={f.professor_email || ''} onChange={set('professor_email')} placeholder="prof@school.edu" />
        </label>
      </div>

      <label className="field">
        <span>Syllabus link</span>
        <Input value={f.syllabus_link || ''} onChange={set('syllabus_link')} placeholder="https://…" />
      </label>

      <label className="field">
        <span>Notes</span>
        <Textarea rows={2} value={f.notes || ''} onChange={set('notes')} />
      </label>

      <div className="form-section">Attendance email (Phase 4)</div>
      <div className="field-row">
        <label className="field">
          <span>Mode</span>
          <Select value={f.email_mode} onValueChange={setV('email_mode')}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="review">Review queue (approve before send)</SelectItem>
              <SelectItem value="auto">Auto-send after grace window</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="field">
          <span>Grace (min)</span>
          <Input type="number" value={f.grace_minutes ?? 120} onChange={set('grace_minutes')} />
        </label>
      </div>
      <div className="field-row">
        <label className="field">
          <span>Send absence email to</span>
          <Select value={f.attendance_recipient} onValueChange={setV('attendance_recipient')}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="professor">Professor</SelectItem>
              <SelectItem value="self">Myself (nudge)</SelectItem>
              <SelectItem value="custom">Custom address</SelectItem>
            </SelectContent>
          </Select>
        </label>
        {f.attendance_recipient === 'custom' && (
          <label className="field">
            <span>Custom email</span>
            <Input value={f.custom_email || ''} onChange={set('custom_email')} />
          </label>
        )}
      </div>

      <div className="form-actions">
        {cls && (
          <Button variant="destructive" onClick={remove} type="button">
            Delete
          </Button>
        )}
        <span className="spacer" />
        <Button variant="ghost" onClick={onClose} type="button">
          Cancel
        </Button>
        <Button onClick={save} disabled={saving} type="button">
          {saving ? 'Saving…' : cls ? 'Save changes' : 'Add class'}
        </Button>
      </div>
    </div>
  );
}
