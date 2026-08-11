// Résumé document layer: versions (master + duplicates), the ops write path,
// name-based section addressing and the id-based item addressing ICE's tools
// rely on. Runs against a scratch DB.
//
// The document itself (schema, paths, sanitizer, legacy migration) is covered
// by resume-schema.test.js — this file is about the DB-backed behaviour.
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

test('the first résumé becomes master and starts as an empty document', () => {
  const { id, error } = R.createResume({ label: 'Master' });
  assert.equal(error, undefined);
  const r = R.getFullResume(id);
  assert.equal(r.label, 'Master');
  assert.equal(r.is_master, true);
  // Version metadata and the document are deliberately separate: op paths are
  // document-relative, so the row's columns can't collide with document keys.
  assert.ok(r.data.basics && r.data.sections && r.data.metadata);
  assert.equal(r.data.sections.experience.items.length, 0);
  assert.equal(r.data.metadata.template, 'onyx');
  assert.equal(r.schema_version, 1);
});

test('a blank label is refused and the second résumé is not master', () => {
  assert.ok(R.createResume({ label: '   ' }).error);
  const { id } = R.createResume({ label: 'Second' });
  assert.equal(R.getFullResume(id).is_master, false);
});

test('resolveResume finds by id, by label, and defaults to the master', () => {
  assert.equal(R.resolveResume({ label: 'Master' }).row.label, 'Master');
  assert.equal(R.resolveResume({ label: 'mAsTeR' }).row.label, 'Master');
  assert.equal(R.resolveResume({}).row.label, 'Master', 'no label should mean the master');
  assert.ok(R.resolveResume({ label: 'nope' }).error);
  assert.ok(R.resolveResume({ id: 99999 }).error);
});

test('resolveSectionKey accepts keys, titles and unambiguous partials', () => {
  const doc = R.getFullResume(R.resolveResume({ label: 'Master' }).row.id).data;
  assert.equal(R.resolveSectionKey(doc, 'experience').id, 'experience');
  assert.equal(R.resolveSectionKey(doc, 'Experience').id, 'experience');
  // The realistic voice phrasing: a phrase that CONTAINS the section name.
  assert.equal(R.resolveSectionKey(doc, 'my professional experience').id, 'experience');
  assert.equal(R.resolveSectionKey(doc, 'summary').id, 'summary');
  const bad = R.resolveSectionKey(doc, 'nonsense');
  assert.ok(bad.error);
  assert.match(bad.error, /Experience/, 'the error should list the real section names');
});

test('addItem speaks the generic entry vocabulary and types it per section', () => {
  const id = R.resolveResume({ label: 'Master' }).row.id;

  const job = R.addItem(id, 'Experience', {
    title: 'Engineer', organization: 'Acme', location: 'NY',
    start_date: 'Jun 2025', current: true, bullets: ['Shipped a thing'],
  });
  assert.equal(job.error, undefined);
  assert.equal(job.section, 'Experience');

  const item = R.getFullResume(id).data.sections.experience.items[0];
  assert.equal(item.company, 'Acme', 'organization should land on the typed field');
  assert.equal(item.position, 'Engineer');
  assert.equal(item.period, 'Jun 2025 – Present');
  assert.equal(item.description, '<ul><li>Shipped a thing</li></ul>');
  assert.equal(item.id, job.id);

  // The same vocabulary against a differently-typed section.
  R.addItem(id, 'Certifications', { title: 'Security+', organization: 'CompTIA' });
  const cert = R.getFullResume(id).data.sections.certifications.items[0];
  assert.equal(cert.title, 'Security+');
  assert.equal(cert.issuer, 'CompTIA', 'organization should become the issuer here');

  // Skills keep their list as keywords rather than as prose bullets.
  R.addItem(id, 'Skills', { title: 'Languages', bullets: ['Python', 'Go'] });
  assert.deepEqual(R.getFullResume(id).data.sections.skills.items[0].keywords, ['Python', 'Go']);

  assert.ok(R.addItem(id, 'No Such Section', { title: 'x' }).error);
});

// metadata.layout — not `sections` — decides what renders. Upstream lets you add
// an item to an unplaced section and shows nothing, with no error.
test('adding to an unplaced section places it so the entry actually renders', () => {
  const { id } = R.createResume({ label: 'Layout' });
  const full = R.getFullResume(id);
  assert.ok(!full.data.metadata.layout.pages[0].main.includes('awards'),
    'precondition: awards starts in the sidebar, not main');

  // Strip awards from the layout entirely, then add to it.
  R.applyResumeOps(id, [
    { op: 'set', path: 'metadata.layout.pages.0.main', value: ['summary'] },
    { op: 'set', path: 'metadata.layout.pages.0.sidebar', value: [] },
  ]);
  R.addItem(id, 'Awards', { title: 'Dean\'s List' });

  const after = R.getFullResume(id);
  const placed = after.data.metadata.layout.pages.some((p) => p.main.includes('awards') || p.sidebar.includes('awards'));
  assert.ok(placed, 'the section should have been placed on a page');
  assert.deepEqual(after.warnings.unplaced, []);
});

test('updateItem patches only what it is given and replaces bullets wholesale', () => {
  const id = R.resolveResume({ label: 'Master' }).row.id;
  const itemId = R.getFullResume(id).data.sections.experience.items[0].id;

  R.updateItem(id, itemId, { title: 'Senior Engineer' });
  let item = R.getFullResume(id).data.sections.experience.items[0];
  assert.equal(item.position, 'Senior Engineer');
  assert.equal(item.company, 'Acme', 'untouched fields must survive a partial patch');
  assert.equal(item.description, '<ul><li>Shipped a thing</li></ul>');

  R.updateItem(id, itemId, { bullets: ['One', 'Two'] });
  item = R.getFullResume(id).data.sections.experience.items[0];
  assert.equal(item.description, '<ul><li>One</li><li>Two</li></ul>');
  assert.equal(item.position, 'Senior Engineer');

  assert.ok(R.updateItem(id, 'no-such-item', { title: 'x' }).error);
  assert.equal(R.updateItem(id, itemId, {}).unchanged, true);
});

test('deleteItem removes exactly one item and reports what went', () => {
  const id = R.resolveResume({ label: 'Master' }).row.id;
  const before = R.getFullResume(id).data.sections.certifications.items;
  const out = R.deleteItem(id, before[0].id);
  assert.equal(out.title, 'Security+');
  assert.equal(R.getFullResume(id).data.sections.certifications.items.length, 0);
  assert.equal(R.getFullResume(id).data.sections.experience.items.length, 1, 'other sections untouched');
  assert.ok(R.deleteItem(id, 'ghost').error);
});

test('setContact patches header fields and leaves the rest alone', () => {
  const id = R.resolveResume({ label: 'Master' }).row.id;
  R.setContact(id, { full_name: 'Jordan', email: 'a@b.c' });
  R.setContact(id, { phone: '555' });
  const d = R.getFullResume(id).data;
  assert.equal(d.basics.name, 'Jordan');
  assert.equal(d.basics.email, 'a@b.c', 'an omitted field must not be blanked');
  assert.equal(d.basics.phone, '555');
  assert.equal(d.sections.experience.items.length, 1, 'content must be untouched by a header patch');
});

// The reason writes are ops and not a whole-document PUT: the sheet commits on
// blur, so two edits are routinely in flight against stale client state.
test('concurrent field edits compose instead of reverting each other', () => {
  const { id } = R.createResume({ label: 'Concurrent' });
  const stale = R.getFullResume(id).data;            // what a client loaded once

  R.applyResumeOps(id, [{ op: 'set', path: 'basics.name', value: 'First edit' }]);
  // A second edit built from the STALE snapshot still only carries its own field.
  assert.equal(stale.basics.name, '', 'precondition: the snapshot predates the first edit');
  R.applyResumeOps(id, [{ op: 'set', path: 'basics.headline', value: 'Second edit' }]);

  const d = R.getFullResume(id).data;
  assert.equal(d.basics.name, 'First edit', 'the first edit was reverted by the second');
  assert.equal(d.basics.headline, 'Second edit');
});

test('a failed op batch changes nothing that was stored', () => {
  const { id } = R.createResume({ label: 'Atomic' });
  R.applyResumeOps(id, [{ op: 'set', path: 'basics.name', value: 'Keep me' }]);
  const before = JSON.stringify(R.getFullResume(id).data);

  const r = R.applyResumeOps(id, [
    { op: 'set', path: 'basics.name', value: 'Should not persist' },
    { op: 'set', path: 'sections.experience.items.#ghost.company', value: 'x' },
  ]);
  assert.ok(r.error, 'the batch should have been rejected');
  assert.equal(JSON.stringify(R.getFullResume(id).data), before);
});

// A client that loaded the document while Content Protocol was masking reads
// holds FAKE data; writing it back would overwrite the real résumé.
test('expected_updated_at rejects a stale write', () => {
  const { id } = R.createResume({ label: 'Stale' });
  R.applyResumeOps(id, [{ op: 'set', path: 'basics.name', value: 'now' }]);
  const current = R.getFullResume(id).updated_at;

  const bad = R.applyResumeOps(id, [{ op: 'set', path: 'basics.name', value: 'from a stale client' }],
    { expectedUpdatedAt: '1999-01-01 00:00:00' });
  assert.equal(bad.stale, true);
  assert.equal(R.getFullResume(id).data.basics.name, 'now');

  const ok = R.applyResumeOps(id, [{ op: 'set', path: 'basics.name', value: 'fresh' }],
    { expectedUpdatedAt: current });
  assert.equal(ok.data.basics.name, 'fresh');
});

test('rich text is sanitized no matter which lane writes it', () => {
  const { id } = R.createResume({ label: 'Sanitize' });
  R.addItem(id, 'Experience', { title: 'X', description: '<p onclick="x">hi</p><script>alert(1)</script>' });
  const desc = R.getFullResume(id).data.sections.experience.items[0].description;
  assert.equal(desc, '<p>hi</p>');

  R.applyResumeOps(id, [{ op: 'set', path: 'summary.content', value: '<img src=x onerror=alert(1)>' }]);
  assert.equal(R.getFullResume(id).data.summary.content, '');
});

test('duplicateResume deep-copies the document and is independent', () => {
  const srcId = R.resolveResume({ label: 'Master' }).row.id;
  const { id } = R.duplicateResume(srcId, 'Copy');
  const copy = R.getFullResume(id);
  assert.equal(copy.label, 'Copy');
  assert.equal(copy.is_master, false, 'a copy is never the master');
  assert.equal(copy.data.basics.name, 'Jordan');
  assert.equal(copy.data.sections.experience.items.length, 1);

  R.updateItem(id, copy.data.sections.experience.items[0].id, { title: 'Changed in the copy' });
  assert.equal(R.getFullResume(srcId).data.sections.experience.items[0].position, 'Senior Engineer',
    'editing the copy must not touch the original');
  assert.ok(R.duplicateResume(99999, 'x').error);
});

test('setMaster moves the star and deleteResume removes the whole document', () => {
  const copyId = R.resolveResume({ label: 'Copy' }).row.id;
  R.setMaster(copyId);
  assert.equal(R.getFullResume(copyId).is_master, true);
  assert.equal(R.getFullResume(R.resolveResume({ label: 'Master' }).row.id).is_master, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM resumes WHERE is_master = 1').get().c, 1);

  R.deleteResume(copyId);
  assert.equal(R.getFullResume(copyId), null);
  assert.ok(R.deleteResume(99999).error);
});

test('resumeForAgent returns readable content without the styling payload', () => {
  const id = R.resolveResume({ label: 'Master' }).row.id;
  const view = R.resumeForAgent(id);
  assert.equal(view.contact.full_name, 'Jordan');
  assert.equal(view.template, 'onyx');
  assert.equal(view.data, undefined, 'the raw document should not be included');
  assert.equal(view.sections.some((s) => s.section === 'Experience'), true);

  const exp = view.sections.find((s) => s.section === 'Experience');
  assert.equal(exp.entries[0].title, 'Senior Engineer');
  assert.equal(exp.entries[0].organization, 'Acme');
  assert.deepEqual(exp.entries[0].bullets, ['One', 'Two'], 'HTML should come back as bullets');
  assert.ok(exp.entries[0].id, 'the agent needs ids to update and delete');
  // Empty sections are omitted rather than sent as twelve empty headings.
  assert.equal(view.sections.some((s) => s.section === 'Publications'), false);
});

test('a corrupt data column repairs instead of making the résumé unopenable', () => {
  const { id } = R.createResume({ label: 'Corrupt' });
  db.prepare('UPDATE resumes SET data = ? WHERE id = ?').run('{not json at all', id);
  const r = R.getFullResume(id);
  assert.ok(r, 'a corrupt document must still open');
  assert.ok(r.data.sections.experience, 'and must be usable');
  assert.equal(r.label, 'Corrupt');
});
