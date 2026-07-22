'use client';

import { useEffect, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';

const PLACEHOLDERS = ['{class_name}', '{date}', '{my_name}'];

export default function EmailTemplates() {
  const [templates, setTemplates] = useState(null);
  const [editing, setEditing] = useState(null);

  function load() {
    api.get('/email/templates').then(setTemplates);
  }
  useEffect(load, []);

  async function save(t) {
    if (t.id) await api.patch(`/email/templates/${t.id}`, t);
    else await api.post('/email/templates', t);
    setEditing(null);
    load();
  }
  async function remove(id) {
    if (!confirm('Delete this template?')) return;
    await api.del(`/email/templates/${id}`);
    load();
  }

  return (
    <Card style={{ marginTop: 16 }}>
      <CardTitleEmber>Absence-email templates</CardTitleEmber>
      <p className="note" style={{ marginTop: 0 }}>
        Placeholders: {PLACEHOLDERS.map((p) => <code key={p} style={{ marginRight: 8 }}>{p}</code>)}
      </p>

      {templates?.map((t) => (
        <div key={t.id} className="tpl-row">
          {editing === t.id ? (
            <TemplateEditor initial={t} onSave={save} onCancel={() => setEditing(null)} />
          ) : (
            <div className="tpl-view">
              <div>
                <b>{t.name}</b>
                <div className="muted">{t.subject}</div>
              </div>
              <div className="tpl-actions">
                <Button variant="ghost" size="sm" onClick={() => setEditing(t.id)}>Edit</Button>
                <Button variant="destructive" size="sm" onClick={() => remove(t.id)}>Delete</Button>
              </div>
            </div>
          )}
        </div>
      ))}

      {editing === 'new' ? (
        <TemplateEditor
          initial={{ name: '', subject: '', body: '' }}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <Button variant="ghost" size="sm" onClick={() => setEditing('new')} style={{ marginTop: 10 }}>
          ＋ New template
        </Button>
      )}
    </Card>
  );
}

function TemplateEditor({ initial, onSave, onCancel }) {
  const [f, setF] = useState(initial);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="form tpl-editor">
      <label className="field">
        <span>Name</span>
        <Input value={f.name} onChange={set('name')} placeholder="Absence notice" />
      </label>
      <label className="field">
        <span>Subject</span>
        <Input value={f.subject} onChange={set('subject')} placeholder="Absence — {class_name} on {date}" />
      </label>
      <label className="field">
        <span>Body</span>
        <Textarea rows={5} value={f.body} onChange={set('body')} />
      </label>
      <div className="form-actions">
        <span className="spacer" />
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button onClick={() => onSave(f)}>Save</Button>
      </div>
    </div>
  );
}
