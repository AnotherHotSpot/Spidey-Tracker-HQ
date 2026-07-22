// In-app + desktop notifications. In-app rows live in the notifications table;
// desktop toasts go through node-notifier (best-effort — never throws).
import { db } from '../db.js';
import { emit } from '../os/events.js';

let notifier = null;
try {
  notifier = (await import('node-notifier')).default;
} catch {
  notifier = null;
}

export function addNotification({ kind, title, body, ref_type, ref_id, desktop = true }) {
  db.prepare(
    'INSERT INTO notifications (kind, title, body, ref_type, ref_id) VALUES (?, ?, ?, ?, ?)'
  ).run(kind || 'info', title, body || null, ref_type || null, ref_id || null);

  emit({
    source: 'system',
    kind: `notification.${kind || 'info'}`,
    actor: 'system',
    ref: ref_type ? { type: ref_type, id: ref_id } : null,
    payload: { title, body: body || null },
  });

  if (desktop && notifier) {
    try {
      notifier.notify({ title: `HQ — ${title}`, message: body || '', appID: 'HQ' });
    } catch {
      /* desktop notifications are best-effort */
    }
  }
}
