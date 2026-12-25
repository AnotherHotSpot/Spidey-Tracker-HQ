'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';

export default function DataBackup() {
  const [backups, setBackups] = useState([]);
  const [net, setNet] = useState(null);
  const [msg, setMsg] = useState(null);
  const fileRef = useRef(null);

  function load() {
    api.get('/data/backups').then(setBackups).catch(() => {});
    api.get('/net').then(setNet).catch(() => {});
  }
  useEffect(load, []);

  async function exportData() {
    const res = await fetch('/api/data/export');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hq-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg('Exported.');
  }
  async function exportIcs() {
    const res = await fetch('/api/data/export.ics');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hq-calendar-${new Date().toISOString().slice(0, 10)}.ics`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg('Calendar exported — import the .ics into any calendar app.');
  }
  async function backupNow() {
    const r = await api.post('/data/backup', {});
    setMsg('Backed up: ' + r.file);
    load();
  }
  async function onImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (!confirm('Import REPLACES all current data with this file (a backup is taken first). Continue?')) { e.target.value = ''; return; }
    let json;
    try { json = JSON.parse(await file.text()); } catch { setMsg('Not a valid JSON file.'); e.target.value = ''; return; }
    setMsg('Importing…');
    try {
      await api.post('/data/import', json);
      setMsg('Imported. Reloading…');
      setTimeout(() => location.reload(), 800);
    } catch (err) {
      setMsg('Import failed: ' + err.message);
    }
    e.target.value = '';
  }

  const fmtSize = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB');

  return (
    <Card style={{ marginTop: 16 }}>
      <CardTitleEmber>Data &amp; backup</CardTitleEmber>
      {msg && <p className="note" style={{ marginTop: 0 }}>{msg}</p>}
      <div className="data-actions">
        <Button onClick={exportData}>⬇ Export all data</Button>
        <Button variant="ghost" onClick={exportIcs}>📅 Export calendar (.ics)</Button>
        <Button variant="ghost" onClick={() => fileRef.current?.click()}>⬆ Import…</Button>
        <Button variant="ghost" onClick={backupNow}>Back up now</Button>
        <input ref={fileRef} type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={onImport} />
      </div>
      <p className="note">
        Auto-backup runs on launch (keeps the last 12 in <code>data/backups/</code>). Everything stays on your machine.
      </p>
      {backups.length > 0 && (
        <ul className="backup-list">
          {backups.map((b) => (
            <li key={b.file}>
              <span>{b.file}</span>
              <span>{fmtSize(b.size)} · {new Date(b.at).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
      {net && (
        <>
          <div className="form-section">Open on your phone</div>
          <p className="note" style={{ marginTop: 0 }}>
            {net.lan ? (
              <>On the same Wi-Fi, open <span className="lan-url">{net.lan}</span> in your phone's browser
              (keep HQ running on this computer).</>
            ) : (
              <>To use HQ on your phone, set <code>HQ_HOST=0.0.0.0</code> in the file <code>.env</code> and
              restart HQ. Any device on your network can open it then.</>
            )}
          </p>
        </>
      )}
    </Card>
  );
}
