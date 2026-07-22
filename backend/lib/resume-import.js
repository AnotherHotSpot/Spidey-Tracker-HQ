// Résumé import: take the user's EXISTING résumé (a .pdf/.docx/.txt/.md file, a
// pasted blob of text, or a .json we exported) and turn it into a structured HQ
// résumé version.
//
// Two stages, deliberately separable so a failure in the second never loses the
// first:
//   1. extractText()   — file bytes → plain text. Local, no LLM.
//   2. structureText() — text → {full_name, sections:[...]} via Claude, which is
//      the only thing that reliably understands an arbitrary résumé layout.
//
// If the model is unavailable or returns junk, we DON'T fail the import: the
// résumé is created with the raw text in an "Imported" prose section, so the
// user's content is always in HQ and editable by hand. Losing their upload
// because the LLM hiccuped would be the worst outcome.
import { db } from '../db.js';
import { runAgentTurn } from '../os/llm/client.js';
import { getOsConfig } from '../os/config.js';
import { emit } from '../os/events.js';
import { createResume, getFullResume, addEntry } from './resume.js';

const MAX_TEXT = 60000; // a résumé is ~2 pages; this is a generous ceiling

/** file bytes → plain text. Throws a user-readable message on unsupported types. */
export async function extractText({ filename = '', buffer, text }) {
  if (typeof text === 'string' && text.trim()) return text.slice(0, MAX_TEXT);
  const ext = String(filename).toLowerCase().split('.').pop();
  if (!buffer?.length) throw new Error('Nothing to import — the file was empty.');

  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    return buffer.toString('utf8').slice(0, MAX_TEXT);
  }
  if (ext === 'docx') {
    const mammoth = (await import('mammoth')).default;
    const { value } = await mammoth.extractRawText({ buffer });
    return (value || '').slice(0, MAX_TEXT);
  }
  if (ext === 'pdf') {
    // pdf-parse v2: a class, not the v1 callable module.
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: buffer });
    try {
      const res = await parser.getText();
      return (res?.text || '').slice(0, MAX_TEXT);
    } finally {
      await parser.destroy?.().catch?.(() => {});
    }
  }
  if (ext === 'doc') {
    throw new Error('Old .doc files aren’t supported — re-save it as .docx or PDF, or paste the text.');
  }
  throw new Error(`Can’t read .${ext} files. Use PDF, DOCX, TXT, MD, or paste the text.`);
}

const SYSTEM = `You convert a résumé into strict JSON for a résumé editor. You NEVER invent facts: use only what the text contains. If a field is absent, omit it.

Output ONLY a JSON object (no prose, no code fence) of exactly this shape:
{
  "full_name": "string",
  "headline": "string — a short tagline/title if present",
  "email": "string",
  "phone": "string",
  "location": "string",
  "links": [{"label": "GitHub", "url": "https://..."}],
  "sections": [
    {"kind": "text", "title": "Summary", "body": "the prose"},
    {"kind": "entries", "title": "Experience", "entries": [
      {"title": "Role or degree or project name",
       "organization": "employer/school",
       "location": "string",
       "start_date": "as written, e.g. Jun 2025",
       "end_date": "as written; omit if current",
       "current": true,
       "bullets": ["achievement line", "..."]}
    ]}
  ]
}

Rules:
- Keep the résumé's own section names and ORDER.
- kind "text" for prose sections (Summary/Objective); kind "entries" for lists (Experience/Education/Projects/Skills/Awards).
- For Skills, make each group an entry: title = the group ("Languages"), bullets = the items.
- Bullets are the achievement lines verbatim — do not rewrite, summarize, or embellish them.
- "current": true only when the text says Present/Current/Now.
- Dates stay exactly as written. Do not normalize them.`;

/** Pull the first balanced {...} object out of a model reply. */
export function extractJsonObject(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

/** text → structured résumé object via Claude. Returns null if it can't. */
export async function structureText(text, { deps } = {}) {
  const run = deps?.runAgentTurn ?? runAgentTurn;
  const res = await run({
    prompt: `Convert this résumé to the JSON object now.\n\n---\n${text}\n---`,
    systemStable: SYSTEM,
    systemVolatile: `Today is ${new Date().toISOString().slice(0, 10)}.`,
    sessionTag: `resume-import-${Date.now()}`,
    purpose: 'resume_import',
    plain: true, // no tools — pure composition
    model: getOsConfig().agent.model,
  });
  return extractJsonObject(res.text);
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Build a résumé from a parsed structure. Defensive on purpose: the input is
 * model output, so every field is validated/coerced and anything unexpected is
 * dropped rather than trusted.
 */
export function buildFromStructure(parsed, label) {
  const { id } = createResume({ label, seedDefaults: false });
  db.prepare(
    `UPDATE resumes SET full_name=?, headline=?, email=?, phone=?, location=?, links=?,
       updated_at = datetime('now') WHERE id = ?`
  ).run(
    str(parsed.full_name), str(parsed.headline), str(parsed.email), str(parsed.phone), str(parsed.location),
    JSON.stringify(
      Array.isArray(parsed.links)
        ? parsed.links.filter((l) => l && (str(l.url) || str(l.label)))
            .map((l) => ({ label: str(l.label) || '', url: str(l.url) || '' }))
        : []
    ),
    id
  );

  const secIns = db.prepare(
    'INSERT INTO resume_sections (resume_id, kind, title, body, sort_order) VALUES (?,?,?,?,?)'
  );
  const sections = Array.isArray(parsed.sections) ? parsed.sections : [];
  let order = 0;
  for (const s of sections) {
    const title = str(s?.title);
    if (!title) continue;
    const kind = s?.kind === 'text' ? 'text' : 'entries';
    const secId = secIns.run(id, kind, title, kind === 'text' ? str(s.body) : null, order++).lastInsertRowid;
    if (kind !== 'entries') continue;
    for (const e of Array.isArray(s.entries) ? s.entries : []) {
      if (!e || (!str(e.title) && !str(e.organization))) continue;
      addEntry(secId, {
        title: str(e.title) ?? str(e.organization),
        organization: str(e.organization),
        location: str(e.location),
        start_date: str(e.start_date),
        end_date: str(e.end_date),
        current: e.current === true,
        bullets: (Array.isArray(e.bullets) ? e.bullets : []).map(str).filter(Boolean),
      });
    }
  }
  return id;
}

/** The raw-text fallback: never lose the user's upload to a bad model reply. */
export function buildFallback(text, label) {
  const { id } = createResume({ label, seedDefaults: false });
  db.prepare('INSERT INTO resume_sections (resume_id, kind, title, body, sort_order) VALUES (?,?,?,?,?)')
    .run(id, 'text', 'Imported', text.slice(0, MAX_TEXT), 0);
  return id;
}

/**
 * Full import. `label` names the new version. Returns the created document plus
 * how it got there, so the UI can be honest about whether Claude structured it
 * or it fell back to raw text.
 */
export async function importResume({ filename, buffer, text, label, json, deps } = {}) {
  const name = (label || '').trim() || 'Imported résumé';

  // Our own export format — no model needed, exact round-trip.
  if (json && typeof json === 'object') {
    const id = buildFromStructure(json, name);
    emit({ source: 'resume', kind: 'resume.imported', ref: { type: 'resume', id }, payload: { via: 'json', label: name } });
    return { resume: getFullResume(id), via: 'json' };
  }

  const raw = await extractText({ filename, buffer, text });
  if (!raw.trim()) {
    throw new Error('No text found in that file — if it’s a scanned image PDF, paste the text instead.');
  }

  let parsed = null;
  let error = null;
  try {
    parsed = await structureText(raw, { deps });
  } catch (e) {
    error = e.message;
  }

  if (parsed && Array.isArray(parsed.sections) && parsed.sections.length) {
    const id = buildFromStructure(parsed, name);
    emit({ source: 'resume', kind: 'resume.imported', ref: { type: 'resume', id }, payload: { via: 'llm', label: name, chars: raw.length } });
    return { resume: getFullResume(id), via: 'llm' };
  }

  const id = buildFallback(raw, name);
  emit({ source: 'resume', kind: 'resume.imported', ref: { type: 'resume', id }, payload: { via: 'raw', label: name, error } });
  return {
    resume: getFullResume(id),
    via: 'raw',
    warning: error
      ? `Couldn’t reach the model to structure it (${error}) — the full text is in an “Imported” section for you to arrange.`
      : 'Couldn’t parse that into sections automatically — the full text is in an “Imported” section for you to arrange.',
  };
}
