// Résumé business logic.
//
// Extracted from backend/routes/resume.js during the Next.js migration.
// backend/os/agent/tools.js imports getFullResume, resolveResume, resolveSection,
// addEntry, updateEntry and setContact so the Jarvis résumé tools drive the SAME
// code path as the UI — one behaviour, one set of events. That import cannot
// point at an Express router once the routers are gone.
//
import { db } from '../db.js';
import { emit } from '../os/events.js';

/** Bump updated_at. Exported because the route layer stamps it after edits. */
export const touch = (id) =>
  db.prepare("UPDATE resumes SET updated_at = datetime('now') WHERE id = ?").run(id);

const parseBullets = (raw) => {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
};
const parseLinks = (raw) => {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; }
  catch { return []; }
};

// The starter skeleton a new résumé gets — the sections nearly every resume has.
const DEFAULT_SECTIONS = [
  { kind: 'text', title: 'Summary', body: '' },
  { kind: 'entries', title: 'Experience' },
  { kind: 'entries', title: 'Education' },
  { kind: 'entries', title: 'Projects' },
  { kind: 'entries', title: 'Skills' },
];

/** The whole document: resume + ordered sections, each with ordered entries. */
export function getFullResume(id) {
  const resume = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
  if (!resume) return null;
  const sections = db
    .prepare('SELECT * FROM resume_sections WHERE resume_id = ? ORDER BY sort_order, id')
    .all(id);
  const entryStmt = db.prepare(
    'SELECT * FROM resume_entries WHERE section_id = ? ORDER BY sort_order, id'
  );
  return {
    ...resume,
    is_master: !!resume.is_master,
    links: parseLinks(resume.links),
    sections: sections.map((s) => ({
      ...s,
      entries: entryStmt.all(s.id).map((e) => ({
        ...e,
        current: !!e.current,
        bullets: parseBullets(e.bullets),
      })),
    })),
  };
}

/** Address a résumé by id or label (case-insensitive), for the agent tools. */
export function resolveResume({ id, label } = {}) {
  if (id) {
    const row = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
    return row ? { row } : { error: `No résumé with id ${id}.` };
  }
  if (!label) {
    // Default to the master, else the only one, else ask.
    const master = db.prepare('SELECT * FROM resumes WHERE is_master = 1 ORDER BY id LIMIT 1').get();
    if (master) return { row: master };
    const all = db.prepare('SELECT * FROM resumes ORDER BY id LIMIT 2').all();
    if (all.length === 1) return { row: all[0] };
    if (!all.length) return { error: 'No résumé exists yet. Create one in the Resume tab first.' };
    return { error: 'Which résumé? Give its label (no master is set).' };
  }
  const rows = db
    .prepare('SELECT * FROM resumes WHERE LOWER(label) LIKE LOWER(?) ORDER BY id LIMIT 6')
    .all(`%${label}%`);
  if (!rows.length) return { error: `No résumé matching “${label}”.` };
  const exact = rows.filter((r) => r.label.toLowerCase() === label.toLowerCase());
  if (exact.length === 1) return { row: exact[0] };
  if (rows.length === 1) return { row: rows[0] };
  return { error: `Ambiguous “${label}” — candidates: ${rows.map((r) => `#${r.id} ${r.label}`).join(', ')}.` };
}

export function createResume({ label, isMaster = false, seedDefaults = true }) {
  const name = (label || '').trim();
  if (!name) return { error: 'label required' };
  // The first résumé is the master unless told otherwise.
  const count = db.prepare('SELECT COUNT(*) n FROM resumes').get().n;
  const master = isMaster || count === 0 ? 1 : 0;
  if (master) db.prepare('UPDATE resumes SET is_master = 0').run();
  const id = db
    .prepare('INSERT INTO resumes (label, is_master, links) VALUES (?,?,?)')
    .run(name, master, '[]').lastInsertRowid;
  if (seedDefaults) {
    const ins = db.prepare(
      'INSERT INTO resume_sections (resume_id, kind, title, body, sort_order) VALUES (?,?,?,?,?)'
    );
    DEFAULT_SECTIONS.forEach((s, i) => ins.run(id, s.kind, s.title, s.body ?? null, i));
  }
  emit({ source: 'resume', kind: 'resume.created', ref: { type: 'resume', id }, payload: { label: name } });
  return { id };
}

/** Deep copy: the resume row, every section, and every entry. */
export function duplicateResume(srcId, label) {
  const src = db.prepare('SELECT * FROM resumes WHERE id = ?').get(srcId);
  if (!src) return { error: `No résumé with id ${srcId}.` };
  const name = (label || `${src.label} (copy)`).trim();
  db.exec('BEGIN'); // node:sqlite has no .transaction()
  try {
    const id = db.prepare(
      `INSERT INTO resumes (label, is_master, full_name, headline, email, phone, location, links)
       VALUES (?,0,?,?,?,?,?,?)`
    ).run(name, src.full_name, src.headline, src.email, src.phone, src.location, src.links).lastInsertRowid;
    const secIns = db.prepare(
      'INSERT INTO resume_sections (resume_id, kind, title, body, sort_order) VALUES (?,?,?,?,?)'
    );
    const entIns = db.prepare(
      `INSERT INTO resume_entries (section_id, title, organization, location, start_date, end_date, current, bullets, sort_order)
       VALUES (?,?,?,?,?,?,?,?,?)`
    );
    const entries = db.prepare('SELECT * FROM resume_entries WHERE section_id = ? ORDER BY sort_order, id');
    for (const s of db.prepare('SELECT * FROM resume_sections WHERE resume_id = ? ORDER BY sort_order, id').all(srcId)) {
      const newSec = secIns.run(id, s.kind, s.title, s.body, s.sort_order).lastInsertRowid;
      for (const e of entries.all(s.id)) {
        entIns.run(newSec, e.title, e.organization, e.location, e.start_date, e.end_date, e.current, e.bullets, e.sort_order);
      }
    }
    db.exec('COMMIT');
    emit({ source: 'resume', kind: 'resume.duplicated', ref: { type: 'resume', id }, payload: { from: srcId, label: name } });
    return { id };
  } catch (e) {
    db.exec('ROLLBACK');
    return { error: e.message };
  }
}

export function setContact(id, patch) {
  const cur = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
  if (!cur) return { error: `No résumé with id ${id}.` };
  const next = {
    label: patch.label ?? cur.label,
    full_name: patch.full_name ?? cur.full_name,
    headline: patch.headline ?? cur.headline,
    email: patch.email ?? cur.email,
    phone: patch.phone ?? cur.phone,
    location: patch.location ?? cur.location,
    links: patch.links !== undefined ? JSON.stringify(patch.links) : cur.links,
  };
  db.prepare(
    `UPDATE resumes SET label=?, full_name=?, headline=?, email=?, phone=?, location=?, links=?,
       updated_at = datetime('now') WHERE id = ?`
  ).run(next.label, next.full_name, next.headline, next.email, next.phone, next.location, next.links, id);
  emit({ source: 'resume', kind: 'resume.updated', ref: { type: 'resume', id }, payload: { fields: Object.keys(patch) } });
  return getFullResume(id);
}

/** Find (or create) a section on a résumé by title — the agent addresses by name. */
export function resolveSection(resumeId, title) {
  const row = db
    .prepare('SELECT * FROM resume_sections WHERE resume_id = ? AND LOWER(title) = LOWER(?)')
    .get(resumeId, title);
  if (row) return { row };
  const titles = db
    .prepare('SELECT title FROM resume_sections WHERE resume_id = ? ORDER BY sort_order, id')
    .all(resumeId).map((r) => r.title);
  return { error: `No “${title}” section. Sections: ${titles.join(', ') || '(none)'}.` };
}

export function addEntry(sectionId, e) {
  const sec = db.prepare('SELECT * FROM resume_sections WHERE id = ?').get(sectionId);
  if (!sec) return { error: `No section with id ${sectionId}.` };
  const next = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM resume_entries WHERE section_id = ?')
    .get(sectionId).n;
  const id = db.prepare(
    `INSERT INTO resume_entries (section_id, title, organization, location, start_date, end_date, current, bullets, sort_order)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(
    sectionId, e.title ?? null, e.organization ?? null, e.location ?? null,
    e.start_date ?? null, e.end_date ?? null, e.current ? 1 : 0,
    JSON.stringify(Array.isArray(e.bullets) ? e.bullets : []), next
  ).lastInsertRowid;
  touch(sec.resume_id);
  emit({
    source: 'resume', kind: 'resume.entry_added', ref: { type: 'resume', id: sec.resume_id },
    payload: { section: sec.title, title: e.title },
  });
  return { id };
}

export function updateEntry(entryId, patch) {
  const cur = db.prepare('SELECT * FROM resume_entries WHERE id = ?').get(entryId);
  if (!cur) return { error: `No entry with id ${entryId}.` };
  const next = {
    title: patch.title ?? cur.title,
    organization: patch.organization ?? cur.organization,
    location: patch.location ?? cur.location,
    start_date: patch.start_date ?? cur.start_date,
    end_date: patch.end_date ?? cur.end_date,
    current: patch.current !== undefined ? (patch.current ? 1 : 0) : cur.current,
    bullets: patch.bullets !== undefined ? JSON.stringify(patch.bullets) : cur.bullets,
  };
  db.prepare(
    `UPDATE resume_entries SET title=?, organization=?, location=?, start_date=?, end_date=?, current=?, bullets=?
      WHERE id = ?`
  ).run(next.title, next.organization, next.location, next.start_date, next.end_date, next.current, next.bullets, entryId);
  const sec = db.prepare('SELECT * FROM resume_sections WHERE id = ?').get(cur.section_id);
  if (sec) touch(sec.resume_id);
  emit({
    source: 'resume', kind: 'resume.entry_updated', ref: { type: 'resume', id: sec?.resume_id },
    payload: { entry_id: entryId, fields: Object.keys(patch) },
  });
  return { ok: true };
}

// ---- routes -----------------------------------------------------------------
