// Résumé import: local text extraction, the JSON the model is asked for, the
// defensive build from (untrusted) model output, and — most importantly — that a
// bad/absent model NEVER loses the user's upload. The LLM is injected, so these
// stay hermetic and offline.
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

test('buildFromStructure maps a model structure into sections and entries', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const id = I.buildFromStructure({
    full_name: 'Jane Doe', headline: 'SWE', email: 'j@x.com', phone: '555', location: 'NY',
    links: [{ label: 'GitHub', url: 'https://gh/j' }],
    sections: [
      { kind: 'text', title: 'Summary', body: 'Engineer.' },
      { kind: 'entries', title: 'Experience', entries: [
        { title: 'SWE Intern', organization: 'Acme', start_date: 'Jun 2024', current: true, bullets: ['Shipped X'] },
      ] },
    ],
  }, 'Built');
  const doc = getFullResume(id);
  assert.equal(doc.label, 'Built');
  assert.equal(doc.full_name, 'Jane Doe');
  assert.equal(doc.email, 'j@x.com');
  assert.deepEqual(doc.links, [{ label: 'GitHub', url: 'https://gh/j' }]);
  assert.deepEqual(doc.sections.map((s) => [s.title, s.kind]), [['Summary', 'text'], ['Experience', 'entries']]);
  assert.equal(doc.sections[0].body, 'Engineer.');
  const e = doc.sections[1].entries[0];
  assert.equal(e.title, 'SWE Intern');
  assert.equal(e.organization, 'Acme');
  assert.equal(e.current, true);
  assert.deepEqual(e.bullets, ['Shipped X']);
  // An import must NOT hijack the master flag from an existing résumé.
  assert.equal(doc.sections.length, 2, 'no default skeleton sections were seeded over the import');
});

test('buildFromStructure is defensive about junk model output', async () => {
  const { getFullResume } = await import('../lib/resume.js');
  const id = I.buildFromStructure({
    full_name: '   ',                       // blank → null, not a stored blank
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
  const doc = getFullResume(id);
  assert.equal(doc.full_name, null, 'blank string stored as null');
  assert.deepEqual(doc.links, [], 'non-array links dropped');
  assert.deepEqual(doc.sections.map((s) => s.title), ['Experience', 'Odd'], 'junk sections dropped');
  const entries = doc.sections[0].entries;
  assert.deepEqual(entries.map((e) => e.title), ['Real Role', 'OrgOnly']);
  assert.deepEqual(entries[0].bullets, ['ok'], 'blank bullets pruned');
  assert.equal(doc.sections[1].kind, 'entries', 'unknown kind coerced to entries');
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
  assert.equal(out.resume.full_name, 'Ada L');
  assert.equal(out.resume.sections[0].entries[0].bullets[0], 'Wrote the first program');
});

test('importResume NEVER loses the upload when the model returns junk', async () => {
  const out = await I.importResume({
    text: 'MY REAL RESUME TEXT', label: 'Junk reply',
    deps: { runAgentTurn: async () => ({ text: 'sorry, I cannot' }) },
  });
  assert.equal(out.via, 'raw');
  assert.match(out.warning, /Imported/);
  assert.equal(out.resume.sections[0].title, 'Imported');
  assert.match(out.resume.sections[0].body, /MY REAL RESUME TEXT/, 'the raw text survived');
});

test('importResume NEVER loses the upload when the model throws', async () => {
  const out = await I.importResume({
    text: 'SECOND REAL RESUME', label: 'Model down',
    deps: { runAgentTurn: async () => { throw new Error('model offline'); } },
  });
  assert.equal(out.via, 'raw');
  assert.match(out.warning, /model offline/, 'the reason is surfaced, not swallowed');
  assert.match(out.resume.sections[0].body, /SECOND REAL RESUME/);
});

test('importResume takes our own JSON export without touching the model', async () => {
  let called = false;
  const out = await I.importResume({
    json: { full_name: 'From JSON', sections: [{ kind: 'text', title: 'Summary', body: 'hi' }] },
    label: 'JSON path',
    deps: { runAgentTurn: async () => { called = true; return { text: '{}' }; } },
  });
  assert.equal(out.via, 'json');
  assert.equal(called, false, 'the JSON path must not spend a model call');
  assert.equal(out.resume.full_name, 'From JSON');
});

test('importResume refuses an empty extraction with a useful message', async () => {
  await assert.rejects(
    () => I.importResume({ text: '   ', filename: 'scan.pdf' }),
    /Nothing to import|No text found/,
  );
});
