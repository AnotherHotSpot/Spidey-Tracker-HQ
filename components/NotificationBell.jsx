'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';

const ICON = { reminder: '⏰', attendance: '📋', budget: '💸', email: '✉️', info: 'ⓘ' };

export default function NotificationBell() {
  const [data, setData] = useState({ unread: 0, items: [] });
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  function load() {
    api.get('/notifications').then(setData).catch(() => {});
  }
  useEffect(() => {
    load();
    const iv = setInterval(load, 30000);
    const onClick = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('click', onClick);
    return () => { clearInterval(iv); document.removeEventListener('click', onClick); };
  }, []);

  async function markAll() {
    await api.post('/notifications/read', {});
    load();
  }
  async function clearAll() {
    await api.del('/notifications');
    load();
  }

  return (
    <div className="bell-wrap" ref={ref}>
      <button className="bell" onClick={() => { setOpen(!open); if (!open) setTimeout(load, 50); }}>
        🔔
        {data.unread > 0 && <span className="bell-badge">{data.unread}</span>}
      </button>
      {open && (
        <div className="notif-panel">
          <div className="notif-head">
            <span>Notifications</span>
            <span className="notif-actions">
              <button className="link-btn" onClick={markAll}>Mark read</button>
              <button className="link-btn" onClick={clearAll}>Clear</button>
            </span>
          </div>
          {data.items.length === 0 ? (
            <p className="empty" style={{ padding: 12 }}>Nothing yet.</p>
          ) : (
            <ul className="notif-list">
              {data.items.map((n) => (
                <li key={n.id} className={'notif' + (n.read ? '' : ' unread')}>
                  <span className="notif-icon">{ICON[n.kind] || 'ⓘ'}</span>
                  <span>
                    <b>{n.title}</b>
                    {n.body && <div className="muted">{n.body}</div>}
                    <div className="notif-time">{new Date(n.created_at + 'Z').toLocaleString()}</div>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
