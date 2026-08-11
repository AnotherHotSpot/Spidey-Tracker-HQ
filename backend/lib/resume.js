// Résumé business logic — the document model.
//
// A résumé is ONE JSON document (Reactive Resume v5 `ResumeData`, see
// lib/resume/schema.js) stored in `resumes.data`. The row keeps only what is
// about the *version* rather than the content: label, is_master, timestamps.
//
// Every mutation funnels through `applyResumeOps` so the sheet, the builder UI
// and ICE's voice tools share one write path, one validation pass and one event
// stream. Direct whole-document writes exist (`saveDoc`) but are reserved for
// import and template switching — see the header of lib/resume/paths.js for why
// field-scoped ops are the default and a whole-doc PUT is not.
//
// `backend/os/agent/tools.js` imports getFullResume/resolveResume/addItem/
// updateItem/deleteItem/setContact so the agent and the Resume tab are one code
// path — one behaviour, one set of events.
import { db } from '../db.js';
import { emit } from '../os/events.js';
import {
  safeDoc, defaultResumeData, blankItem, uid, sectionById, docWarnings,
  SECTION_KEYS, TITLE_FIELD, SCHEMA_VERSION,
} from '../../lib/resume/schema.js';
import { applyOps, getPath } from '../../lib/resume/paths.js';
import { entryToItem, itemToEntry } from '../../lib/resume/entry.js';
import { htmlToText } from '../../lib/resume/html.js';

/** Bump updated_at. Exported because the route layer stamps it after edits. */
export const touch = (id) =>
  db.prepare("UPDATE resumes SET updated_at = datetime('now') WHERE id = ?").run(id);

const parseDoc = (raw) => {
  try { return safeDoc(JSON.parse(raw)); } catch { return defaultResumeData(); }
};

/**
 * The whole thing: version metadata plus the document under `data`.
 *
 * Nested rather than spread on purpose — the v5 document owns top-level keys
 * like `metadata` and `sections`, and merging them with row columns would make
 * every op path ambiguous about whether it addresses the row or the document.
 * Op paths are always document-relative.
 */
export function getFullResume(id) {
  const row = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
  if (!row) return null;
  const data = parseDoc(row.data);
  return {
    id: row.id,
    label: row.label,
    is_master: !!row.is_master,
    created_at: row.created_at,
    updated_at: row.updated_at,
    schema_version: row.schema_version ?? SCHEMA_VERSION,
    warnings: docWarnings(data),
    data,
  };
}

export const listResumes = () =>
  db.prepare('SELECT id, label, is_master, updated_at, created_at FROM resumes ORDER BY is_master DESC, id')
    .all().map((r) => ({ ...r, is_master: !!r.is_master }));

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

export function createResume({ label, isMaster = false, data = null } = {}) {
  const name = (label || '').trim();
  if (!name) return { error: 'label required' };
  // The first résumé is the master unless told otherwise.
  const count = db.prepare('SELECT COUNT(*) n FROM resumes').get().n;
  const master = isMaster || count === 0 ? 1 : 0;
  if (master) db.prepare('UPDATE resumes SET is_master = 0').run();
  const doc = data ? safeDoc(data) : defaultResumeData();
  const id = db
    .prepare('INSERT INTO resumes (label, is_master, data, schema_version) VALUES (?,?,?,?)')
    .run(name, master, JSON.stringify(doc), SCHEMA_VERSION).lastInsertRowid;
  emit({ source: 'resume', kind: 'resume.created', ref: { type: 'resume', id }, payload: { label: name } });
  return { id };
}

/** A copy is fully independent — one JSON blob, so this is a straight clone. */
export function duplicateResume(srcId, label) {
  const src = db.prepare('SELECT * FROM resumes WHERE id = ?').get(srcId);
  if (!src) return { error: `No résumé with id ${srcId}.` };
  const name = (label || `${src.label} (copy)`).trim();
  const id = db
    .prepare('INSERT INTO resumes (label, is_master, data, schema_version) VALUES (?,0,?,?)')
    .run(name, src.data ?? JSON.stringify(defaultResumeData()), src.schema_version ?? SCHEMA_VERSION)
    .lastInsertRowid;
  emit({ source: 'resume', kind: 'resume.duplicated', ref: { type: 'resume', id }, payload: { from: srcId, label: name } });
  return { id };
}

export function deleteResume(id) {
  const row = db.prepare('SELECT label FROM resumes WHERE id = ?').get(id);
  if (!row) return { error: `No résumé with id ${id}.` };
  db.prepare('DELETE FROM resumes WHERE id = ?').run(id);
  emit({ source: 'resume', kind: 'resume.deleted', ref: { type: 'resume', id }, payload: { label: row.label } });
  return { ok: true };
}

export function setMaster(id) {
  const row = db.prepare('SELECT id FROM resumes WHERE id = ?').get(id);
  if (!row) return { error: `No résumé with id ${id}.` };
  db.exec('BEGIN'); // node:sqlite has no .transaction()
  try {
    db.prepare('UPDATE resumes SET is_master = 0').run();
    db.prepare('UPDATE resumes SET is_master = 1 WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return { error: e.message }; }
  return getFullResume(id);
}

// ---- writing ----------------------------------------------------------------

/**
 * Persist a whole document. Validation happens HERE, not at the callers, so the
 * ops lane, the import lane and the agent lane cannot disagree about what a
 * valid résumé is — and rich text is sanitized on the way through (the schema
 * does it) no matter which lane wrote it.
 */
export function saveDoc(id, doc, { label, kind = 'resume.updated', payload = {}, actor } = {}) {
  const row = db.prepare('SELECT id FROM resumes WHERE id = ?').get(id);
  if (!row) return { error: `No résumé with id ${id}.` };
  const clean = safeDoc(doc);
  const name = label === undefined ? undefined : String(label).trim();
  if (name !== undefined && !name) return { error: 'label cannot be blank' };
  db.prepare(
    `UPDATE resumes SET data = ?, schema_version = ?, label = COALESCE(?, label),
       updated_at = datetime('now') WHERE id = ?`
  ).run(JSON.stringify(clean), SCHEMA_VERSION, name ?? null, id);
  emit({ source: 'resume', kind, ref: { type: 'resume', id }, payload, ...(actor ? { actor } : {}) });
  return getFullResume(id);
}

/**
 * THE write path. Reads the row fresh, applies the ops against it, validates,
 * persists — all inside one transaction.
 *
 * Reading fresh is the point: the sheet commits a field on blur, so clicking
 * field A then field B sends B built from pre-A client state. Applying
 * `{path, value}` server-side against current data lands both edits, where a
 * whole-document PUT would have B silently revert A.
 */
export function applyResumeOps(id, ops, { expectedUpdatedAt, actor } = {}) {
  const row = db.prepare('SELECT * FROM resumes WHERE id = ?').get(id);
  if (!row) return { error: `No résumé with id ${id}.` };
  // Optional optimistic-concurrency check. The case that matters: a client that
  // loaded the document while the Content Protocol was masking reads holds FAKE
  // data — writing it back would overwrite the real résumé with stand-ins.
  if (expectedUpdatedAt && row.updated_at && expectedUpdatedAt !== row.updated_at) {
    return { error: 'stale', stale: true };
  }
  let next;
  try {
    next = applyOps(parseDoc(row.data), ops);
  } catch (e) {
    return { error: e.message };
  }
  const clean = safeDoc(next);
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE resumes SET data = ?, schema_version = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(clean), SCHEMA_VERSION, id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return { error: e.message }; }
  emit({
    source: 'resume', kind: 'resume.updated', ref: { type: 'resume', id },
    payload: { fields: ops.map((o) => o.path) }, ...(actor ? { actor } : {}),
  });
  return getFullResume(id);
}

// ---- addressing sections and items by name (the agent's view) ---------------

/**
 * Resolve a human's section name ("experience", "Professional Experience") to a
 * section id. Built-in keys win over custom titles so "skills" always means the
 * built-in Skills section even when a custom section is also called that.
 */
export function resolveSectionKey(doc, name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return { error: 'section required' };
  if (SECTION_KEYS.includes(q)) return { id: q };
  if (q === 'summary') return { id: 'summary' };

  const byTitle = SECTION_KEYS.find((k) => doc.sections[k].title.toLowerCase() === q);
  if (byTitle) return { id: byTitle };
  const custom = doc.customSections.find((c) => c.title.toLowerCase() === q);
  if (custom) return { id: custom.id };

  // Loose match last, and only when it is UNAMBIGUOUS. Containment is checked
  // both ways on purpose: the common voice phrasing is a phrase that contains
  // the section name ("my professional experience" → experience), not an
  // abbreviation of it. Abbreviations like "certs" deliberately don't resolve —
  // guessing from a shared prefix would make "prof…" mean Profiles as readily
  // as Professional Experience, and writing to the wrong section is worse than
  // asking.
  const hit = (a, b) => a.includes(b) || b.includes(a);
  const loose = SECTION_KEYS.filter((k) => hit(k, q) || hit(doc.sections[k].title.toLowerCase(), q));
  const looseCustom = doc.customSections.filter((c) => hit(c.title.toLowerCase(), q));
  if (loose.length + looseCustom.length === 1) return { id: loose[0] ?? looseCustom[0].id };

  const names = [...SECTION_KEYS.map((k) => doc.sections[k].title), ...doc.customSections.map((c) => c.title)];
  return { error: `No “${name}” section. Sections: ${names.join(', ')}.` };
}

/** Locate an item anywhere in the document by its id. */
export function findItem(doc, itemId) {
  for (const k of SECTION_KEYS) {
    const i = doc.sections[k].items.findIndex((it) => it.id === itemId);
    if (i !== -1) return { sectionId: k, type: k, section: doc.sections[k], item: doc.sections[k].items[i], index: i };
  }
  for (const c of doc.customSections) {
    const i = c.items.findIndex((it) => it.id === itemId);
    if (i !== -1) return { sectionId: c.id, type: c.type, section: c, item: c.items[i], index: i };
  }
  return null;
}

const itemsPathFor = (doc, sectionId) =>
  (doc.sections[sectionId] ? `sections.${sectionId}.items` : `customSections.#${sectionId}.items`);

/** The display name of an item, for event payloads and confirmation strings. */
export const itemLabel = (type, item) => item?.[TITLE_FIELD[type] ?? 'name'] || item?.title || '(untitled)';

/**
 * Ensure a section actually appears on a page. `metadata.layout` — not
 * `sections` — decides what renders, so adding an item to an unplaced section
 * would put it in the document and nowhere on the paper. Upstream has exactly
 * this bug; here, adding to a section places it if it isn't already.
 */
function ensurePlaced(doc, sectionId) {
  const placed = doc.metadata.layout.pages.some((p) => p.main.includes(sectionId) || p.sidebar.includes(sectionId));
  if (!placed) doc.metadata.layout.pages[0].main.push(sectionId);
  return doc;
}

export function addItem(resumeId, sectionName, fields = {}, { actor } = {}) {
  const full = getFullResume(resumeId);
  if (!full) return { error: `No résumé with id ${resumeId}.` };
  const sec = resolveSectionKey(full.data, sectionName);
  if (sec.error) return { error: sec.error };

  const target = sectionById(full.data, sec.id);
  const type = full.data.sections[sec.id] ? sec.id : target.type;
  // `fields` is the GENERIC entry vocabulary, not typed v5 fields — one
  // vocabulary the agent can actually keep straight. See lib/resume/entry.js.
  const item = entryToItem(type, fields);

  const doc = ensurePlaced(structuredClone(full.data), sec.id);
  let next;
  try {
    next = applyOps(doc, [{ op: 'insert', path: itemsPathFor(doc, sec.id), value: item }]);
  } catch (e) { return { error: e.message }; }

  const saved = saveDoc(resumeId, next, {
    kind: 'resume.entry_added',
    payload: { section: target.title, title: itemLabel(type, item) },
    actor,
  });
  if (saved.error) return saved;
  return { id: item.id, section: target.title, resume: full.label };
}

export function updateItem(resumeId, itemId, patch = {}, { actor } = {}) {
  const full = getFullResume(resumeId);
  if (!full) return { error: `No résumé with id ${resumeId}.` };
  const found = findItem(full.data, itemId);
  if (!found) return { error: `No item with id ${itemId} on “${full.label}”.` };

  // Only the fields passed change — a partial patch must never blank the rest,
  // so the existing item is the base that entryToItem writes over.
  if (!Object.values(patch).some((v) => v !== undefined)) return { ok: true, unchanged: true };
  const merged = entryToItem(found.type, patch, found.item);

  let next;
  try {
    next = applyOps(full.data, [
      { op: 'set', path: `${itemsPathFor(full.data, found.sectionId)}.#${itemId}`, value: merged },
    ]);
  } catch (e) { return { error: e.message }; }
  const saved = saveDoc(resumeId, next, {
    kind: 'resume.entry_updated',
    payload: { entry_id: itemId, fields: Object.keys(patch) },
    actor,
  });
  if (saved.error) return saved;
  return { ok: true, section: found.section.title };
}

export function deleteItem(resumeId, itemId, { actor } = {}) {
  const full = getFullResume(resumeId);
  if (!full) return { error: `No résumé with id ${resumeId}.` };
  const found = findItem(full.data, itemId);
  if (!found) return { error: `No item with id ${itemId} on “${full.label}”.` };

  let next;
  try {
    next = applyOps(full.data, [{ op: 'remove', path: `${itemsPathFor(full.data, found.sectionId)}.#${itemId}` }]);
  } catch (e) { return { error: e.message }; }

  // The UI delete used to emit nothing while the agent delete did; both go
  // through here now, so the activity feed sees every deletion.
  const saved = saveDoc(resumeId, next, {
    kind: 'resume.entry_deleted',
    payload: { entry_id: itemId, title: itemLabel(found.type, found.item) },
    actor,
  });
  if (saved.error) return saved;
  return { ok: true, title: itemLabel(found.type, found.item) };
}

// ---- contact convenience ----------------------------------------------------

// The agent (and the legacy API) speak `full_name`/`headline`/…; the document
// calls them `basics.*`. Accept both spellings rather than making callers care.
const CONTACT_FIELDS = {
  full_name: 'name', name: 'name', headline: 'headline', email: 'email',
  phone: 'phone', location: 'location',
};

/**
 * Patch the header fields (and optionally the version label) in one call.
 * Omitted fields are preserved.
 */
export function setContact(id, patch = {}, { actor } = {}) {
  const full = getFullResume(id);
  if (!full) return { error: `No résumé with id ${id}.` };

  const ops = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === 'label') continue;
    const field = CONTACT_FIELDS[k];
    if (field) ops.push({ op: 'set', path: `basics.${field}`, value: String(v ?? '') });
  }
  if (patch.website !== undefined) ops.push({ op: 'set', path: 'basics.website', value: patch.website });

  let next = full.data;
  if (ops.length) {
    try { next = applyOps(full.data, ops); } catch (e) { return { error: e.message }; }
  }
  return saveDoc(id, next, {
    label: patch.label,
    payload: { fields: Object.keys(patch) },
    actor,
  });
}

/** Read a single value out of a résumé by document path — used by summarize(). */
export const readPath = (id, path) => {
  const full = getFullResume(id);
  return full ? getPath(full.data, path) : undefined;
};

/**
 * A compact, readable projection for ICE.
 *
 * The raw v5 document is ~11 KB of mostly styling — layout arrays, colours,
 * typography, per-item `hidden`/`website` objects — and handing that to the
 * model on every read burns the context it needs for the actual task while
 * teaching it twelve field vocabularies it will then get wrong. This returns
 * content only, in the ONE generic entry vocabulary (see lib/resume/entry.js),
 * with the ids the mutate tools need.
 */
export function resumeForAgent(id) {
  const full = getFullResume(id);
  if (!full) return null;
  const d = full.data;

  const pack = (sectionId, type, sec) => {
    const items = sec.items.filter((it) => !it.hidden).map((it) => itemToEntry(type, it));
    return items.length ? { section: sec.title, id: sectionId, entries: items } : null;
  };

  const sections = [
    ...SECTION_KEYS.map((k) => (d.sections[k].hidden ? null : pack(k, k, d.sections[k]))),
    ...d.customSections.map((c) => (c.hidden ? null : pack(c.id, c.type, c))),
  ].filter(Boolean);

  return {
    id: full.id,
    label: full.label,
    is_master: full.is_master,
    updated_at: full.updated_at,
    template: d.metadata.template,
    contact: {
      full_name: d.basics.name, headline: d.basics.headline,
      email: d.basics.email, phone: d.basics.phone, location: d.basics.location,
    },
    summary: htmlToText(d.summary.content),
    sections,
    // Surfaced so the model can tell the user why something it just added isn't
    // showing up on the page, instead of adding it a second time.
    warnings: full.warnings.unplaced.length ? { not_on_any_page: full.warnings.unplaced } : undefined,
  };
}
