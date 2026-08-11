// Résumé import: local text extraction, the JSON the model is asked for, the
// defensive build from (untrusted) model output, and — most importantly — that a
// bad/absent model NEVER loses the user's upload. The LLM is injected, so these
// stay hermetic and offline.
//
// The first two tests are also a COUPLING GUARD: backend/lib/syllabus-import.js
// imports extractText and extractJsonObject from resume-import.js, so those two
// signatures must survive any rewrite of this module.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-resume-import-test-'));
process.env.HQ_DB = path.join(dir, 'import.db');

let I;
before(async () => { I = await import('../lib/resume-import.js'); });
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

test('extractJsonObject handles fenced, bare, and junk model replies', () => {
  assert.deepEqual(I.extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(I.extractJsonObject('sure:\n{"a":[1,2]}\nhope that helps'), { a: [1, 2] });
  assert.equal(I.extractJsonObject('I cannot do that'), null);
  assert.equal(I.extractJsonObject(''), null);
  assert.equal(I.extractJsonObject('{ not valid json'), null);
});

test('extractText reads text formats and refuses what it cannot parse', async () => {
  assert.equal(await I.extractText({ filename: 'r.txt', buffer: Buffer.from('Hello résumé') }), 'Hello résumé');
  assert.equal(await I.extractText({ filename: 'r.md', buffer: Buffer.from('# Me') }), '# Me');
  assert.equal(await I.extractText({ text: 'pasted text wins' }), 'pasted text wins');
  await assert.rejects(() => I.extractText({ filename: 'r.pages', buffer: Buffer.from('x') }), /Can’t read \.pages/);
  await assert.rejects(() => I.extractText({ filename: 'r.doc', buffer: Buffer.from('x') }), /re-save it as \.docx/);
  await assert.rejects(() => I.extractText({ filename: 'r.pdf' }), /was empty/);
});

test('matchTemplate maps style hints onto the nearest preset', () => {
  assert.deepEqual(I.matchTemplate({ font: 'serif' }), { template: 'classic' });
  assert.deepEqual(I.matchTemplate({ font: 'serif', centered: true }), { template: 'elegant' });
  assert.deepEqual(I.matchTemplate({ font: 'sans', accent: '#2563A8' }), { template: 'modern', accent: '#2563a8' });
  assert.deepEqual(I.matchTemplate({ font: 'sans', dense: true }), { template: 'compact' });
  assert.deepEqual(I.matchTemplate({ font: 'sans' }), { template: 'minimal' });
  assert.deepEqual(I.matchTemplate({ font: 'sans', accent: 'blue-ish' }), { template: 'minimal' }, 'junk accent dropped');
  assert.deepEqual(I.matchTemplate(null), {}, 'no hints → no style');
  assert.deepEqual(I.matchTemplate('serif'), {}, 'non-object hints → no style');
});

test('buildFromStructure turns model output into a typed v5 document', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const id = I.buildFromStructure({
    full_name: 'Jane Doe', headline: 'SWE', email: 'j@x.com', phone: '555', location: 'NY',
    links: [{ label: 'GitHub', url: 'https://github.com/jane' }],
    sections: [
      { kind: 'text', title: 'Summary', body: 'Engineer.' },
      { kind: 'entries', title: 'Experience', entries: [
        { title: 'SWE Intern', organization: 'Acme', start_date: 'Jun 2024', current: true, bullets: ['Shipped X'] },
      ] },
    ],
  }, 'Built');

  const r = getFullResume(id);
  assert.equal(r.label, 'Built');
  assert.equal(r.data.basics.name, 'Jane Doe');
  assert.equal(r.data.basics.email, 'j@x.com');
  assert.match(r.data.summary.content, /Engineer\./);

  // The model speaks the flat entry vocabulary; the document stores typed fields.
  const job = r.data.sections.experience.items[0];
  assert.equal(job.position, 'SWE Intern');
  assert.equal(job.company, 'Acme');
  assert.equal(job.period, 'Jun 2024 – Present');
  assert.equal(job.description, '<ul><li>Shipped X</li></ul>');

  // Links become Profiles, which is where every template renders them.
  assert.equal(r.data.sections.profiles.items[0].network, 'GitHub');
  assert.equal(r.data.sections.profiles.items[0].username, 'jane');

  // Everything imported has to be on a page or it renders as nothing.
  assert.deepEqual(r.warnings.unplaced, []);
});

test('buildFromStructure maps detected style hints onto v5 metadata', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const hinted = I.buildFromStructure({
    full_name: 'Styled', sections: [{ kind: 'text', title: 'Summary', body: 'x' }],
    style: { font: 'sans', accent: '#7a1f2b' },
  }, 'Styled import');
  const m = getFullResume(hinted).data.metadata;
  assert.equal(m.template, 'rhyhorn', 'the legacy "modern" preset maps onto a ported template');
  assert.equal(m.design.colors.primary, 'rgba(122, 31, 43, 1)', 'hex accents become rgba');
});

test('buildFromStructure is defensive about junk model output', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const id = I.buildFromStructure({
    full_name: '   ',                       // blank
    links: 'not-an-array',                  // wrong type → dropped
    sections: [
      null,                                 // junk
      { title: '   ' },                     // titleless → skipped
      { kind: 'entries', title: 'Experience', entries: [
        {},                                 // empty → skipped
        { title: 'Real Role', bullets: ['ok', '', null, '  '] }, // blank bullets pruned
        { organization: 'OrgOnly' },        // titleless but has org → title falls back to org
      ] },
      { kind: 'weird', title: 'Odd' },      // unknown kind → treated as entries
    ],
  }, 'Junk');

  const d = getFullResume(id).data;
  assert.equal(d.basics.name, '', 'blank name stored as empty, never as "   "');
  assert.equal(d.sections.profiles.items.length, 0, 'non-array links dropped');
  const items = d.sections.experience.items;
  assert.deepEqual(items.map((e) => e.position), ['Real Role', 'OrgOnly']);
  assert.equal(items[0].description, '<ul><li>ok</li></ul>', 'blank bullets pruned');
  assert.ok(d.customSections.some((c) => c.title === 'Odd'), 'unrecognised heading kept as a custom section');
});

// The whole justification for adopting Reactive Resume's schema verbatim is that
// a document can move between HQ and rxresu.me. Guard it rather than assume it.
test('a v5 document round-trips through import unchanged', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const { defaultResumeData } = await import('../../lib/resume/schema.js');

  const original = defaultResumeData();
  original.basics.name = 'Round Trip';
  original.basics.email = 'rt@x.com';
  original.metadata.template = 'kakuna';
  original.metadata.design.colors.primary = 'rgba(12, 34, 56, 1)';
  original.metadata.page.format = 'letter';
  original.sections.experience.items.push({
    id: 'rt-1', hidden: false, company: 'Acme', position: 'Engineer', location: 'NY',
    period: '2024 – Present', website: { url: '', label: '', inlineLink: false },
    description: '<ul><li>Kept verbatim</li></ul>', roles: [],
  });

  // Exactly what leaves HQ as an export and comes back as an upload.
  const wire = JSON.parse(JSON.stringify(original));
  assert.equal(I.isV5Document(wire), true, 'a v5 document must be recognised as one');

  const id = I.buildFromStructure(wire, 'Round trip');
  assert.deepEqual(getFullResume(id).data, original, 'the document changed on the way through');
});

test('importResume uses the model when it returns usable JSON', async () => {
  const structured = JSON.stringify({
    full_name: 'Ada L', sections: [{ kind: 'entries', title: 'Experience', entries: [
      { title: 'Engineer', organization: 'Analytical', bullets: ['Wrote the first program'] }] }],
  });
  const out = await I.importResume({
    text: 'whatever the file said', label: 'LLM path',
    deps: { runAgentTurn: async () => ({ text: structured }) },
  });
  assert.equal(out.via, 'llm');
  assert.equal(out.warning, undefined);
  assert.equal(out.resume.data.basics.name, 'Ada L');
  assert.equal(out.resume.data.sections.experience.items[0].description, '<ul><li>Wrote the first program</li></ul>');
});

test('importResume NEVER loses the upload when the model returns junk', async () => {
  const out = await I.importResume({
    text: 'MY REAL RESUME TEXT', label: 'Junk reply',
    deps: { runAgentTurn: async () => ({ text: 'sorry, I cannot' }) },
  });
  assert.equal(out.via, 'raw');
  assert.match(out.warning, /Imported/);
  assert.equal(out.resume.data.summary.title, 'Imported');
  assert.match(out.resume.data.summary.content, /MY REAL RESUME TEXT/, 'the raw text survived');
  // The fallback shows only the summary — a wall of empty headings would read
  // as though the import had mangled the file.
  assert.deepEqual(out.resume.data.metadata.layout.pages[0].main, ['summary']);
});

test('importResume NEVER loses the upload when the model throws', async () => {
  const out = await I.importResume({
    text: 'SECOND REAL RESUME', label: 'Model down',
    deps: { runAgentTurn: async () => { throw new Error('model offline'); } },
  });
  assert.equal(out.via, 'raw');
  assert.match(out.warning, /model offline/, 'the reason is surfaced, not swallowed');
  assert.match(out.resume.data.summary.content, /SECOND REAL RESUME/);
});

test('importResume takes JSON without touching the model', async () => {
  let called = false;
  const out = await I.importResume({
    json: { full_name: 'From JSON', sections: [{ kind: 'text', title: 'Summary', body: 'hi' }] },
    label: 'JSON path',
    deps: { runAgentTurn: async () => { called = true; return { text: '{}' }; } },
  });
  assert.equal(out.via, 'json');
  assert.equal(called, false, 'the JSON path must not spend a model call');
  assert.equal(out.resume.data.basics.name, 'From JSON');
});

test('importResume refuses an empty extraction with a useful message', async () => {
  await assert.rejects(
    () => I.importResume({ text: '   ', filename: 'scan.pdf' }),
    /Nothing to import|No text found/,
  );
});
