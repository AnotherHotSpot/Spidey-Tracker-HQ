// Résumé editor: versions (master + duplicates), sections/entries with ordering,
// bullets round-tripping through their JSON column, cascade deletes, and the
// name-based addressing the Jarvis tools rely on. Runs against a scratch DB.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-resume-test-'));
process.env.HQ_DB = path.join(dir, 'resume.db');

let R, db;
before(async () => {
  R = await import('../lib/resume.js');
  ({ db } = await import('../db.js'));
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('the first résumé becomes master and gets the default sections', () => {
  const { id, error } = R.createResume({ label: 'Master' });
  assert.equal(error, undefined);
  const doc = R.getFullResume(id);
  assert.equal(doc.is_master, true, 'first one is the master');
  assert.deepEqual(doc.sections.map((s) => s.title), ['Summary', 'Experience', 'Education', 'Projects', 'Skills']);
  assert.equal(doc.sections[0].kind, 'text', 'Summary is a prose section');
  assert.equal(doc.sections[1].kind, 'entries');
  assert.deepEqual(doc.links, [], 'links default to an empty array, not null');
});

test('createResume requires a label and later résumés are not master', () => {
  assert.ok(R.createResume({ label: '  ' }).error, 'blank label refused');
  const { id } = R.createResume({ label: 'SWE — Acme' });
  assert.equal(R.getFullResume(id).is_master, false);
});

test('entries round-trip bullets through JSON and append in order', () => {
  const { row } = R.resolveResume({ label: 'Master' });
  const sec = R.resolveSection(row.id, 'Experience').row;
  const a = R.addEntry(sec.id, { title: 'Intern', organization: 'SURE', bullets: ['Did X', 'Did Y'], current: true });
  const b = R.addEntry(sec.id, { title: 'TA', organization: 'School' });
  assert.ok(a.id && b.id);
  const entries = R.getFullResume(row.id).sections.find((s) => s.title === 'Experience').entries;
  assert.deepEqual(entries.map((e) => e.title), ['Intern', 'TA'], 'appended in insertion order');
  assert.deepEqual(entries[0].bullets, ['Did X', 'Did Y']);
  assert.equal(entries[0].current, true, 'current comes back as a boolean');
  assert.deepEqual(entries[1].bullets, [], 'missing bullets read as an empty array');
});

test('updateEntry patches only what it is given; bullets replace wholesale', () => {
  const { row } = R.resolveResume({ label: 'Master' });
  const e = R.getFullResume(row.id).sections.find((s) => s.title === 'Experience').entries[0];
  R.updateEntry(e.id, { bullets: ['Only this'] });
  const after = R.getFullResume(row.id).sections.find((s) => s.title === 'Experience').entries[0];
  assert.deepEqual(after.bullets, ['Only this']);
  assert.equal(after.title, 'Intern', 'untouched fields survive');
  assert.equal(after.organization, 'SURE');
  assert.ok(R.updateEntry(999999, { title: 'x' }).error, 'unknown entry errors');
});

test('resolveResume: by label, by id, defaults to master, reports ambiguity', () => {
  assert.equal(R.resolveResume({}).row.label, 'Master', 'no argument → the master');
  assert.equal(R.resolveResume({ label: 'acme' }).row.label, 'SWE — Acme', 'case-insensitive partial');
  assert.ok(R.resolveResume({ label: 'nope' }).error);
  assert.ok(R.resolveResume({ id: 999999 }).error);
  const byId = R.resolveResume({ label: 'Master' });
  assert.equal(R.resolveResume({ id: byId.row.id }).row.label, 'Master');
});

test('resolveSection addresses by title and lists options when wrong', () => {
  const { row } = R.resolveResume({ label: 'Master' });
  assert.equal(R.resolveSection(row.id, 'experience').row.title, 'Experience', 'case-insensitive');
  const miss = R.resolveSection(row.id, 'Awards');
  assert.match(miss.error, /No “Awards” section/);
  assert.match(miss.error, /Experience/, 'error lists the real sections');
});

test('setContact updates the header and leaves omitted fields alone', () => {
  const { row } = R.resolveResume({ label: 'Master' });
  R.setContact(row.id, { full_name: 'Jordan R', email: 'me@example.com', links: [{ label: 'GitHub', url: 'https://x' }] });
  const doc = R.setContact(row.id, { phone: '555-0100' });
  assert.equal(doc.full_name, 'Jordan R', 'earlier field survives a later patch');
  assert.equal(doc.phone, '555-0100');
  assert.deepEqual(doc.links, [{ label: 'GitHub', url: 'https://x' }], 'links round-trip as JSON');
});

test('duplicateResume deep-copies sections and entries, and is never master', () => {
  const src = R.resolveResume({ label: 'Master' }).row;
  const { id } = R.duplicateResume(src.id, 'Tailored — Bank');
  const copy = R.getFullResume(id);
  const orig = R.getFullResume(src.id);
  assert.equal(copy.is_master, false, 'a copy never steals master');
  assert.equal(copy.full_name, orig.full_name, 'contact copied');
  assert.deepEqual(copy.sections.map((s) => s.title), orig.sections.map((s) => s.title));
  const copyExp = copy.sections.find((s) => s.title === 'Experience');
  const origExp = orig.sections.find((s) => s.title === 'Experience');
  assert.deepEqual(copyExp.entries.map((e) => e.title), origExp.entries.map((e) => e.title));
  assert.deepEqual(copyExp.entries[0].bullets, origExp.entries[0].bullets);

  // The copy must be INDEPENDENT — editing it must not touch the original.
  R.updateEntry(copyExp.entries[0].id, { title: 'Changed' });
  assert.equal(
    R.getFullResume(src.id).sections.find((s) => s.title === 'Experience').entries[0].title,
    'Intern',
    'editing the copy left the original alone'
  );
  assert.ok(R.duplicateResume(999999, 'x').error, 'duplicating a missing résumé errors');
});

test('deleting a résumé cascades to its sections and entries', () => {
  const { id } = R.createResume({ label: 'Throwaway' });
  const sec = R.resolveSection(id, 'Experience').row;
  R.addEntry(sec.id, { title: 'Temp' });
  db.prepare('DELETE FROM resumes WHERE id = ?').run(id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM resume_sections WHERE resume_id = ?').get(id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM resume_entries WHERE section_id = ?').get(sec.id).n, 0);
});

test('addEntry rejects an unknown section', () => {
  assert.ok(R.addEntry(999999, { title: 'x' }).error);
});
