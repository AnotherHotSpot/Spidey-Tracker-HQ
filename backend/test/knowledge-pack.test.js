// The knowledge pack's value depends on structure, not prose: parse.js splits a
// note at every heading, so ONE ATOMIC FACT PER HEADING is what makes a query
// for "WinRM ports" retrieve the WinRM card instead of forty unrelated ones.
// These tests pin that structure (and the "never index a wrong answer" rule)
// against the real trainer content, running the generator in --dry mode so
// nothing is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HQ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRAINER = path.resolve(HQ, '..', 'pentest-trainer', 'renderer', 'js', 'data');
const SCRIPT = path.join(HQ, 'scripts', 'knowledge-pack.mjs');
const haveTrainer = existsSync(path.join(TRAINER, 'terms.js'));

// The trainer app lives outside this repo, so skip cleanly if it is absent
// rather than failing a checkout that only has hq/.
const maybe = (name, fn) => test(name, { skip: haveTrainer ? false : 'pentest-trainer not present' }, fn);

function trainerData() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  for (const f of ['terms.js', 'tools.js', 'questions.js', 'flashcards.js', 'labs.js']) {
    vm.runInContext(readFileSync(path.join(TRAINER, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox.window.DATA;
}

maybe('--dry writes nothing and reports the full corpus', () => {
  const out = execFileSync(process.execPath, [SCRIPT, '--dry'], { encoding: 'utf8' });
  const m = out.match(/(\d+) notes, (\d+) retrievable sections/);
  assert.ok(m, `expected a summary line, got: ${out.slice(0, 200)}`);
  const [, notes, sections] = m.map(Number);
  assert.ok(notes > 20, `expected a real pack, got ${notes} notes`);

  // Every atomic item must become its own retrievable section.
  const d = trainerData();
  const items = d.terms.length + d.tools.length + d.questions.length +
                d.flashcards.length + d.labs.length;
  assert.ok(
    sections >= items,
    `${sections} sections for ${items} source items — some items share a heading and will retrieve as a blob`
  );
  assert.match(out, /\[dry\] HQ\/Reference\/PenTest\//);
  assert.doesNotMatch(out, /^ *create /m); // dry mode never writes
});

maybe('every generated path stays inside the vault HQ/ folder', () => {
  const out = execFileSync(process.execPath, [SCRIPT, '--dry'], { encoding: 'utf8' });
  const paths = [...out.matchAll(/\[dry\] (\S.*?\.md) \(/g)].map((m) => m[1]);
  assert.ok(paths.length > 20);
  for (const p of paths) {
    assert.ok(p.startsWith('HQ/'), `${p} escapes the HQ/ folder the writer allows`);
    assert.doesNotMatch(p, /\.\./, `${p} contains a traversal segment`);
  }
});

const emitted = () =>
  JSON.parse(execFileSync(process.execPath, [SCRIPT, '--emit'], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }));

maybe('exam questions index the correct answer only — never a distractor', () => {
  // Retrieving a wrong multiple-choice option as context is how you teach a
  // model something false, so the generator must drop the distractors.
  const d = trainerData();
  const notes = emitted();
  const examText = notes
    .filter((n) => n.relPath.includes('Exam Review'))
    .map((n) => n.content)
    .join('\n');
  assert.ok(examText.length > 1000, 'no exam-review notes were generated');

  // Match each question's OWN "Correct answer:" line. A plain substring sweep
  // is wrong here: a short distractor like "Nmap" legitimately appears inside
  // other questions' explanations, and one question's distractor can be another
  // question's correct answer.
  const byQuestion = new Map();
  for (const section of examText.split(/^## /m).slice(1)) {
    const [heading, ...rest] = section.split('\n');
    const m = rest.join('\n').match(/^\*\*Correct answer:\*\* (.+)$/m);
    if (m) byQuestion.set(heading.trim(), m[1].trim());
  }

  let checked = 0;
  for (const q of d.questions) {
    const stated = byQuestion.get(q.q.trim());
    if (stated === undefined) continue; // question not in the pack
    checked++;
    assert.equal(
      stated, q.options[q.answer].trim(),
      `question "${q.q.slice(0, 60)}…" is indexed with the wrong answer — it would be retrieved as truth`
    );
  }
  assert.ok(checked > 20, `expected most questions in the pack, only saw ${checked}`);
  assert.equal(byQuestion.size, checked, 'an exam section carries a question not in the source bank');
});

maybe('every section is one atomic fact with real body text under it', () => {
  for (const note of emitted()) {
    const sections = note.content.split(/^## /m).slice(1);
    if (note.relPath.endsWith('PenTest Reference.md')) continue; // the index note
    assert.ok(sections.length > 0, `${note.relPath} has no ## sections — it would chunk as one blob`);
    for (const s of sections) {
      const [heading, ...rest] = s.split('\n');
      assert.ok(heading.trim().length > 0, `${note.relPath} has an empty heading`);
      assert.ok(
        rest.join('\n').trim().length > 0,
        `${note.relPath} section "${heading.slice(0, 40)}" has no body — an empty chunk retrieves nothing`
      );
    }
  }
});
