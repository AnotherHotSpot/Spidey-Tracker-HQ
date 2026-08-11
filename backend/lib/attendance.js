// Attendance logic + absence-email queue.
//  - Marking a class occurrence 'missed' queues an absence email.
//  - Review-queue mode (default): the email waits in the queue for one-click
//    approval; approving opens a mailto: draft in the user's own mail app.
//  - Auto mode: same queue and same mailto: flow — nothing is ever sent by HQ
//    itself (the app is offline by design). The mode changes the notification
//    wording, and scheduled_at records when the grace window ends so a future
//    auto-approve step could use it; nothing consumes it today.
import { db, getSetting } from '../db.js';
import { addNotification } from './notify.js';
import { syncAttendanceActivity } from './activity.js';
import { emit } from '../os/events.js';

export function renderTemplate(str, vars) {
  return String(str || '').replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));
}

export function resolveRecipient(cls) {
  if (!cls) return getSetting('self_email', '');
  if (cls.attendance_recipient === 'self')
    return getSetting('self_email', '') || getSetting('user_email', '');
  if (cls.attendance_recipient === 'custom') return cls.custom_email || '';
  return cls.professor_email || '';
}

// os_events kind per (source_type, new status). 'class.skipped' and
// 'event.missed' predate the rest and are spelled exactly as they always were.
const EVENT_KINDS = {
  class: {
    attended: 'class.attended',
    missed: 'class.skipped',
    excused: 'class.excused',
    pending: 'class.unmarked',
    upcoming: 'class.unmarked',
  },
  event: {
    attended: 'event.attended',
    missed: 'event.missed',
    excused: 'event.excused',
    pending: 'event.unmarked',
    upcoming: 'event.unmarked',
  },
};

/**
 * Roll a set of status counts into the two numbers a record is read for.
 * `held` = meetings with a recorded outcome; `rate` is attended out of the
 * meetings that count against you, so an excused absence neither helps nor
 * hurts. Null rate = nothing recorded yet (0% would be a lie).
 */
export function attendanceRate({ attended = 0, missed = 0, excused = 0 } = {}) {
  const counted = attended + missed;
  return {
    held: attended + missed + excused,
    rate: counted ? Math.round((attended / counted) * 100) : null,
  };
}

export function markAttendance(occId, status) {
  const occ = db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
  if (!occ) return null;
  db.prepare('UPDATE occurrences SET attendance_status = ? WHERE id = ?').run(status, occId);
  if (status === 'missed' && occ.source_type === 'class') queueAbsenceEmail(occ);
  // Correcting a mis-click: an absence email still sitting in the queue for a
  // meeting that is no longer 'missed' is an apology for something that didn't
  // happen, so drop it. Already-sent mail is history and stays.
  if (occ.attendance_status === 'missed' && status !== 'missed') {
    db.prepare(
      `UPDATE email_log SET status = 'cancelled' WHERE occurrence_id = ? AND status = 'queued'`
    ).run(occId);
  }
  syncAttendanceActivity(occ, status); // productivity auto-log (idempotent)
  // Every recorded verdict goes on the bus, not just absences: the Classes tab
  // reloads off `source: 'classes'`, so a mark ICE makes by voice has to be
  // announced or an open page keeps showing the old record. The two original
  // kinds keep their exact names — anything already reading them still reads
  // the same thing.
  const kind = EVENT_KINDS[occ.source_type === 'class' ? 'class' : 'event'][status];
  if (kind) {
    emit({
      source: occ.source_type === 'class' ? 'classes' : 'events',
      kind,
      ref: { type: 'occurrence', id: occId },
      payload: { title: occ.title, date: occ.date, status },
    });
  }
  return db.prepare('SELECT * FROM occurrences WHERE id = ?').get(occId);
}

export function queueAbsenceEmail(occ) {
  // Don't double-queue for the same occurrence.
  const existing = db
    .prepare(`SELECT id FROM email_log WHERE occurrence_id = ? AND status IN ('queued','sent')`)
    .get(occ.id);
  if (existing) return;

  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(occ.source_id);
  if (!cls) return;

  const tpl = cls.template_id
    ? db.prepare('SELECT * FROM email_templates WHERE id = ?').get(cls.template_id)
    : db.prepare('SELECT * FROM email_templates ORDER BY id LIMIT 1').get();

  const vars = {
    class_name: cls.name,
    date: occ.date,
    my_name: getSetting('user_name', ''),
  };
  const subject = renderTemplate(tpl?.subject || 'Absence — {class_name} on {date}', vars);
  const body = renderTemplate(
    tpl?.body || 'Hi,\n\nI missed {class_name} on {date}.\n\nThanks,\n{my_name}',
    vars
  );

  const mode = cls.email_mode || 'review';
  const grace = Number(cls.grace_minutes || 120);
  const scheduled = mode === 'auto' ? new Date(Date.now() + grace * 60000).toISOString() : null;

  db.prepare(
    `INSERT INTO email_log (occurrence_id, recipient, subject, body, status, mode, scheduled_at)
     VALUES (?, ?, ?, ?, 'queued', ?, ?)`
  ).run(occ.id, resolveRecipient(cls), subject, body, mode, scheduled);

  addNotification({
    kind: 'email',
    title: mode === 'auto' ? 'Absence email scheduled' : 'Absence email needs approval',
    body: `${cls.name} — ${occ.date} → ${resolveRecipient(cls) || '(no recipient set)'}`,
    ref_type: 'email',
    ref_id: occ.id,
  });
}

// Mark a queued absence email as sent. Actual sending happens in the user's own
// mail app (the UI opens a mailto: draft), so this just records it.
export function markEmailSent(logId) {
  const row = db.prepare('SELECT * FROM email_log WHERE id = ?').get(logId);
  if (!row) return null;
  db.prepare(`UPDATE email_log SET status = 'sent', sent_at = datetime('now') WHERE id = ?`).run(logId);
  return db.prepare('SELECT * FROM email_log WHERE id = ?').get(logId);
}
