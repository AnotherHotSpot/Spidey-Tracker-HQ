// Syllabus import: the defensive sanitize of (untrusted) model output, the
// preview/apply split — parseSyllabus must create NOTHING — and apply's
// re-import dedup. The LLM is injected, so these stay hermetic and offline.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-syllabus-import-test-'));
process.env.HQ_DB = path.join(dir, 'syllabus.db');

let S, db, classId;
before(async () => {
  S = await import('../lib/syllabus-import.js');
  ({ db } = await import('../db.js'));
  classId = db.prepare(
    `INSERT INTO classes (name, days, term_start, term_end) VALUES ('CS 301', 'Mon,Wed', '2026-08-24', '2026-12-11')`
  ).run().lastInsertRowid;
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('validDate accepts real YYYY-MM-DD dates only', () => {
  assert.equal(S.validDate('2026-09-12'), '2026-09-12');
  assert.equal(S.validDate('2026-02-30'), null, 'not a real calendar date');
  assert.equal(S.validDate('Sept 12'), null);
  assert.equal(S.validDate('2026-9-1'), null, 'unpadded is not the stored format');
  assert.equal(S.validDate(null), null);
});

test('sanitizeAssignments validates, dedups, prioritizes, and sorts model output', () => {
  const out = S.sanitizeAssignments({
    assignments: [
      { title: 'Final Exam', due_date: '2026-12-10', kind: 'exam', points: 200 },
      { title: 'HW 1', due_date: '2026-09-04', kind: 'homework', notes: 'Ch. 1–2' },
      { title: 'HW 1', due_date: '2026-09-04', kind: 'homework' },  // dupe → dropped
      { title: '   ', due_date: '2026-09-05' },                     // titleless → dropped
      null,                                                         // junk → dropped
      { title: 'Essay', due_date: 'sometime week 9', kind: 'paper' }, // bad date → undated
      { title: 'Weird', due_date: '2026-10-01', kind: 'party' },    // unknown kind → other
    ],
  });
  assert.deepEqual(out.map((a) => a.title), ['HW 1', 'Weird', 'Final Exam', 'Essay'], 'due order, undated last');
  assert.equal(out[0].notes, 'Ch. 1–2');
  assert.equal(out[1].kind, 'other');
  const exam = out.find((a) => a.title === 'Final Exam');
  assert.equal(exam.priority, 'high', 'exams are high priority');
  assert.equal(exam.notes, '200 pts');
  assert.equal(out.find((a) => a.title === 'Essay').due_date, null);
  assert.equal(out.find((a) => a.title === 'Essay').priority, 'high', 'papers are high priority');
});

test('parseSyllabus previews via the model and creates NO tasks', async () => {
  const reply = JSON.stringify({
    course: 'CS 301',
    assignments: [
      { title: 'HW 1', due_date: '2026-09-04', kind: 'homework' },
      { title: 'Midterm', due_date: '2026-10-14', kind: 'exam' },
    ],
  });
  let promptSeen = '';
  const out = await S.parseSyllabus({
    classId,
    text: 'Course schedule: HW 1 due Sept 4. Midterm Oct 14.',
    deps: { runAgentTurn: async ({ prompt }) => { promptSeen = prompt; return { text: reply }; } },
  });
  assert.equal(out.class.name, 'CS 301');
  assert.deepEqual(out.assignments.map((a) => a.title), ['HW 1', 'Midterm']);
  assert.match(promptSeen, /Term starts 2026-08-24/, 'term dates seed the date resolution');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get().n, 0, 'preview writes nothing');
});

test('parseSyllabus surfaces model failure instead of inventing a list', async () => {
  await assert.rejects(
    () => S.parseSyllabus({ classId, text: 'schedule', deps: { runAgentTurn: async () => { throw new Error('model offline'); } } }),
    /model offline/,
  );
  await assert.rejects(
    () => S.parseSyllabus({ classId, text: 'schedule', deps: { runAgentTurn: async () => ({ text: 'no json here' }) } }),
    /Couldn’t parse/,
  );
  await assert.rejects(() => S.parseSyllabus({ classId: 999999, text: 'x' }), /no longer exists/);
  await assert.rejects(() => S.parseSyllabus({ classId, text: '   ', filename: 'scan.pdf' }), /Nothing to import|No text found/);
});

test('applySyllabus creates class tasks and a re-import skips what exists', () => {
  const list = [
    { title: 'HW 1', due_date: '2026-09-04', kind: 'homework' },
    { title: 'Midterm', due_date: '2026-10-14', kind: 'exam' },
    { title: 'Reading response', due_date: null, kind: 'reading' },
  ];
  const first = S.applySyllabus(classId, list);
  assert.equal(first.created.length, 3);
  assert.equal(first.skipped, 0);
  const mid = first.created.find((t) => t.title === 'Midterm');
  assert.equal(mid.class_id, classId);
  assert.equal(mid.priority, 'high');
  assert.equal(mid.due_date, '2026-10-14');

  // Same syllabus again, one new row → only the new row lands.
  const second = S.applySyllabus(classId, [...list, { title: 'HW 2', due_date: '2026-09-11', kind: 'homework' }]);
  assert.equal(second.created.length, 1);
  assert.equal(second.created[0].title, 'HW 2');
  assert.equal(second.skipped, 3);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks WHERE class_id = ?').get(classId).n, 4);
});

test('applySyllabus refuses junk input', () => {
  assert.throws(() => S.applySyllabus(classId, []), /Nothing to add/);
  assert.throws(() => S.applySyllabus(classId, [{ title: '  ' }]), /Nothing to add/);
  assert.throws(() => S.applySyllabus(999999, [{ title: 'HW' }]), /no longer exists/);
});
