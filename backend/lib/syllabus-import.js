// Syllabus import: drop a class syllabus (.pdf/.docx/.txt/.md or pasted text)
// and get the semester's assignment list as HQ tasks tied to that class.
//
// Same two-stage shape as resume-import.js (and it reuses that file's
// extractText/extractJsonObject so there is ONE document-reading code path):
//   1. extractText()        — file bytes → plain text. Local, no LLM.
//   2. structureSyllabus()  — text → {assignments:[...]} via Claude, seeded with
//      the class's term dates so "Week 3 Friday" and "Sept 12" resolve to real
//      YYYY-MM-DD dates.
//
// Unlike the résumé (where a bad model reply still creates a document), a bad
// reply here creates NOTHING: bulk-inserting forty hallucinated deadlines is
// worse than asking the user to retry. parseSyllabus is therefore a pure
// preview — no DB writes — and applySyllabus only runs on the reviewed list the
// user confirmed in the UI.
import { db } from '../db.js';
import { runAgentTurn } from '../os/llm/client.js';
import { getOsConfig } from '../os/config.js';
import { emit } from '../os/events.js';
import { extractText, extractJsonObject } from './resume-import.js';
import { createTask } from './tasks.js';

export const KINDS = ['homework', 'quiz', 'exam', 'project', 'paper', 'lab', 'reading', 'discussion', 'other'];
const HIGH_PRIORITY = new Set(['exam', 'project', 'paper']);

const SYSTEM = `You extract the assignment list from a course syllabus into strict JSON for a task manager. You NEVER invent work that the syllabus does not mention, and you NEVER guess dates the syllabus does not support.

Output ONLY a JSON object (no prose, no code fence) of exactly this shape:
{
  "course": "course code/name as written, e.g. CS 301",
  "assignments": [
    {"title": "Homework 1 — Recursion",
     "due_date": "YYYY-MM-DD",
     "kind": "homework",
     "points": 100,
     "notes": "submission details, chapter coverage, or weight — only if stated"}
  ]
}

Rules:
- An assignment is anything the student must SUBMIT or SIT: homework, problem sets, quizzes, exams (including midterms/finals), projects and their milestones, papers, labs, graded discussions/presentations. Skip plain lecture topics and ungraded suggested readings.
- "kind" is one of: ${KINDS.join(', ')}.
- Dates: resolve everything to YYYY-MM-DD using the term dates you are given. "Week N" counts from the term start week; a weekday within a week means that week's occurrence. A month/day without a year gets the year the term makes it fall in. If the syllabus gives NO usable date for an item, OMIT "due_date" — never guess one.
- Recurring patterns ("quiz every Friday", "homework due each Monday") expand into one entry per occurrence across the term, numbered (Quiz 1, Quiz 2, ...), but only when the syllabus states the pattern.
- Titles stay close to the syllabus's own wording. "points" only when a point value or percentage is stated (use the number).
- If the document is not a syllabus or contains no assignments, return {"assignments": []}.`;

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 'YYYY-MM-DD' that is also a real calendar date, else null. */
export function validDate(v) {
  const s = str(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/**
 * Model output → clean assignment list. Defensive on purpose: every field is
 * validated/coerced, junk rows and in-list duplicates are dropped rather than
 * trusted. Returns rows shaped for the review UI (and for applySyllabus).
 */
export function sanitizeAssignments(parsed) {
  const rows = Array.isArray(parsed?.assignments) ? parsed.assignments : [];
  const seen = new Set();
  const out = [];
  for (const a of rows) {
    const title = str(a?.title);
    if (!title) continue;
    const due_date = validDate(a?.due_date);
    const key = `${title.toLowerCase()}|${due_date ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = KINDS.includes(a?.kind) ? a.kind : 'other';
    const points = Number.isFinite(a?.points) && a.points > 0 ? a.points : null;
    out.push({
      title: title.slice(0, 200),
      due_date,
      kind,
      priority: HIGH_PRIORITY.has(kind) ? 'high' : 'med',
      notes: [str(a?.notes), points != null ? `${points} pts` : null].filter(Boolean).join(' — ') || null,
    });
  }
  // Dated work in due order, undated work at the end (the UI flags it for review).
  return out.sort((x, y) => (x.due_date ?? '9999').localeCompare(y.due_date ?? '9999'));
}

/** text + class term context → sanitized assignment list via Claude. */
export async function structureSyllabus(text, cls, { deps } = {}) {
  const run = deps?.runAgentTurn ?? runAgentTurn;
  const term = [
    cls?.term_start ? `Term starts ${cls.term_start}.` : null,
    cls?.term_end ? `Term ends ${cls.term_end}.` : null,
    cls?.days ? `The class meets ${cls.days}.` : null,
  ].filter(Boolean).join(' ');
  const res = await run({
    prompt: `Class: ${cls?.name ?? 'unknown'}. ${term || 'No term dates are on file — only use dates the syllabus itself makes unambiguous.'}\n\nExtract the assignment list from this syllabus now.\n\n---\n${text}\n---`,
    systemStable: SYSTEM,
    systemVolatile: `Today is ${new Date().toISOString().slice(0, 10)}.`,
    sessionTag: `syllabus-import-${Date.now()}`,
    purpose: 'syllabus_import',
    plain: true, // no tools — pure extraction
    model: getOsConfig().agent.model,
  });
  const parsed = extractJsonObject(res.text);
  if (!parsed) return null;
  return { course: str(parsed.course), assignments: sanitizeAssignments(parsed) };
}

/**
 * Full parse, preview only — NO tasks are created here. Throws a user-readable
 * message when the file is unreadable or the model can't produce a list.
 */
export async function parseSyllabus({ classId, filename, buffer, text, deps } = {}) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls) throw new Error('That class no longer exists.');

  const raw = await extractText({ filename, buffer, text });
  if (!raw.trim()) {
    throw new Error('No text found in that file — if it’s a scanned image PDF, paste the text instead.');
  }

  let structured;
  try {
    structured = await structureSyllabus(raw, cls, { deps });
  } catch (e) {
    throw new Error(`Couldn’t reach the model to read the syllabus (${e.message}) — try again in a moment.`);
  }
  if (!structured) {
    throw new Error('Couldn’t parse that into an assignment list — try again, or paste just the schedule/assignments section.');
  }

  return {
    class: { id: cls.id, name: cls.name, term_start: cls.term_start, term_end: cls.term_end },
    course: structured.course,
    assignments: structured.assignments,
    via: 'llm',
  };
}

/**
 * Create tasks for the reviewed list. Input is what the UI sends back after the
 * user edited/unchecked rows, so it is re-sanitized here — the browser is not
 * trusted any more than the model is. Skips anything that already exists as an
 * open task for this class with the same title + due date, so re-importing an
 * updated syllabus doesn't double everything up.
 */
export function applySyllabus(classId, assignments) {
  const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls) throw new Error('That class no longer exists.');
  const clean = sanitizeAssignments({ assignments });
  if (!clean.length) throw new Error('Nothing to add — no valid assignments in the list.');

  const exists = db.prepare(
    `SELECT 1 FROM tasks WHERE class_id = ? AND status = 'open' AND title = ? AND COALESCE(due_date,'') = COALESCE(?, '')`
  );
  const created = [];
  let skipped = 0;
  db.exec('BEGIN');
  try {
    for (const a of clean) {
      if (exists.get(classId, a.title, a.due_date)) { skipped++; continue; }
      created.push(createTask({
        title: a.title,
        due_date: a.due_date,
        priority: a.priority,
        class_id: classId,
        notes: a.notes,
      }));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  emit({
    source: 'classes', kind: 'class.syllabus_imported',
    ref: { type: 'class', id: cls.id },
    payload: { name: cls.name, created: created.length, skipped },
  });
  return { created, skipped };
}
