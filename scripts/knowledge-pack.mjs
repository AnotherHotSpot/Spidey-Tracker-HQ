// Knowledge packs: turn curated study content into vault notes the agent can
// RETRIEVE, so the local model answers from real text instead of memory.
//
// Why this exists: prompt scaffolding (backend/os/llm/expertise.js) can fix a
// small model's DISCIPLINE but not its RECALL — told to be careful, granite
// stops inventing CVE numbers, but it still doesn't know which port WinRM uses.
// Retrieval is the fix for recall, and HQ already has the whole pipeline:
// chunked notes, FTS5 + sqlite-vec hybrid search, and the `search_vault` /
// `recall` tools the agent already calls.
//
// Source: an offline study app you point the script at. Its data files are
// browser globals (`window.DATA.*`), so they are evaluated in a tiny vm shim
// rather than imported.
//
// Chunking is the design constraint. parse.js splits a note at every heading
// and labels each chunk "<title> — <heading>", so ONE ATOMIC FACT PER HEADING
// is what makes retrieval precise: a question about WinRM should pull the WinRM
// card, not a wall of forty unrelated ports. Every generator below follows that.
//
// Writes go through the normal guarded writer (HQ/ folder only, provenance
// ledger, refuses to clobber anything HQ did not create), so re-running is safe
// and the user's own notes are untouchable.
//
// Usage: npm run os:knowledge  [-- --dry]
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HQ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRAINER = path.resolve(HQ, '..', 'pentest-trainer', 'renderer', 'js', 'data');
const FOLDER = 'HQ/Reference/PenTest';
const DRY = process.argv.includes('--dry');
// --emit dumps the generated notes as JSON and exits: lets the tests assert on
// real content (that distractors never get indexed, that headings are atomic)
// without writing to the vault.
const EMIT = process.argv.includes('--emit');
const TODAY = new Date().toISOString().slice(0, 10);

// ---- load the trainer's browser-global data files ---------------------------

function loadTrainerData() {
  const files = ['terms.js', 'tools.js', 'questions.js', 'flashcards.js', 'labs.js'];
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  for (const f of files) {
    const abs = path.join(TRAINER, f);
    if (!existsSync(abs)) throw new Error(`Trainer data file missing: ${abs}`);
    vm.runInContext(readFileSync(abs, 'utf8'), sandbox, { filename: f });
  }
  const d = sandbox.window.DATA || {};
  for (const key of ['terms', 'tools', 'questions', 'flashcards', 'labs']) {
    if (!Array.isArray(d[key])) throw new Error(`Trainer data.${key} did not load as an array`);
  }
  return d;
}

// ---- note assembly ----------------------------------------------------------

// Filename-safe, but keep it readable: a category like "Web / App" should read
// "Web & App", not "Web - App" (the note title is also the retrieval label).
const slug = (s) =>
  s.replace(/\s*[\\/]\s*/g, ' & ').replace(/[:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();

function frontmatter(title, extra = {}) {
  const tags = ['pentest', 'security', 'PT0-003', 'reference', 'knowledge-pack'];
  return [
    '---',
    `title: ${title}`,
    `source: pentest-trainer (offline PT0-003 study app)`,
    `generated: ${TODAY}`,
    `tags: [${tags.join(', ')}]`,
    ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`),
    '---',
    '',
  ].join('\n');
}

function groupBy(rows, key) {
  const out = new Map();
  for (const r of rows) {
    const k = (typeof key === 'function' ? key(r) : r[key]) || 'General';
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(r);
  }
  return out;
}

// Each note opens with a one-line orientation so a retrieved chunk from the
// intro still tells the reader what corpus it came from.
function noteHeader(title, blurb) {
  return `${frontmatter(title)}# ${title}\n\n${blurb} Part of [[PenTest Reference]].\n\n`;
}

function buildTerms(terms) {
  const notes = [];
  for (const [category, rows] of groupBy(terms, 'category')) {
    const title = `PenTest Terms - ${slug(category)}`;
    let body = noteHeader(title, `PT0-003 glossary for **${category}**.`);
    for (const t of rows) {
      body += `## ${t.term}\n${t.def}\n\n`;
    }
    notes.push({ relPath: `${FOLDER}/${title}.md`, content: body });
  }
  return notes;
}

function buildTools(tools) {
  const notes = [];
  for (const [category, rows] of groupBy(tools, 'category')) {
    const title = `PenTest Tools - ${slug(category)}`;
    let body = noteHeader(title, `PT0-003 tool reference for **${category}** — what each tool does, how it is invoked, and what the output means.`);
    for (const t of rows) {
      body += `## ${t.name}\n`;
      body += `*Category:* ${t.category} · *Phase:* ${t.phase}\n\n`;
      body += `${t.desc}\n\n`;
      if (t.examples?.length) {
        body += 'Common invocations:\n\n';
        for (const ex of t.examples) body += `- \`${ex.cmd}\` — ${ex.note}\n`;
        body += '\n';
      }
      if (t.notes) body += `Notes: ${t.notes}\n\n`;
    }
    notes.push({ relPath: `${FOLDER}/${title}.md`, content: body });
  }
  return notes;
}

const DOMAINS = {
  1: 'Engagement Management',
  2: 'Reconnaissance & Enumeration',
  3: 'Vulnerability Discovery & Analysis',
  4: 'Attacks & Exploits',
  5: 'Post-exploitation & Lateral Movement',
};

// The practice questions are indexed for their EXPLANATIONS — the reasoning is
// the reusable knowledge. The distractors are dropped on purpose: retrieving a
// wrong option as context is how you teach a model something false.
function buildQuestions(questions) {
  const notes = [];
  for (const [domain, rows] of groupBy(questions, 'domain')) {
    const name = DOMAINS[domain] || `Domain ${domain}`;
    const title = `PenTest Exam Review - Domain ${domain} ${slug(name)}`;
    let body = noteHeader(title, `Worked PT0-003 exam questions for **${name}** — the correct answer and why it is correct.`);
    for (const q of rows) {
      const correct = q.options?.[q.answer];
      if (!correct) continue;
      body += `## ${q.q}\n`;
      body += `**Correct answer:** ${correct}\n\n`;
      body += `${q.explain}\n\n`;
    }
    notes.push({ relPath: `${FOLDER}/${title}.md`, content: body });
  }
  return notes;
}

function buildFlashcards(cards) {
  const notes = [];
  for (const [deck, rows] of groupBy(cards, 'deck')) {
    const title = `PenTest Facts - ${slug(deck)}`;
    let body = noteHeader(title, `High-yield PT0-003 recall facts on **${deck}**.`);
    for (const c of rows) {
      body += `## ${c.front}\n${c.back}\n\n`;
    }
    notes.push({ relPath: `${FOLDER}/${title}.md`, content: body });
  }
  return notes;
}

function buildLabs(labs) {
  const notes = [];
  for (const [tool, rows] of groupBy(labs, 'tool')) {
    const title = `PenTest Commands - ${slug(tool)}`;
    let body = noteHeader(title, `Hands-on **${tool}** command tasks with the correct invocation and why it works.`);
    for (const l of rows) {
      body += `## ${l.task}\n`;
      body += `**Command:** \`${l.sample}\`\n\n`;
      if (l.explain) body += `${l.explain}\n\n`;
    }
    notes.push({ relPath: `${FOLDER}/${title}.md`, content: body });
  }
  return notes;
}

function buildIndex(all) {
  const title = 'PenTest Reference';
  let body = frontmatter(title);
  body += `# ${title}\n\n`;
  body += 'Generated knowledge pack for CompTIA PenTest+ (PT0-003), extracted from an offline ' +
    'study app you point the script at so Spidey can retrieve it with `search_vault` / `recall` ' +
    'instead of answering from memory. Regenerate with `npm run os:knowledge`.\n\n';
  const byKind = groupBy(all, (n) => n.kind);
  for (const [kind, rows] of byKind) {
    body += `## ${kind}\n`;
    for (const r of rows) {
      body += `- [[${path.basename(r.relPath, '.md')}]]\n`;
    }
    body += '\n';
  }
  return { relPath: `${FOLDER}/${title}.md`, content: body, kind: 'Index' };
}

// ---- main -------------------------------------------------------------------

const data = loadTrainerData();
const notes = [
  ...buildTerms(data.terms).map((n) => ({ ...n, kind: 'Glossary' })),
  ...buildTools(data.tools).map((n) => ({ ...n, kind: 'Tools' })),
  ...buildQuestions(data.questions).map((n) => ({ ...n, kind: 'Exam review' })),
  ...buildFlashcards(data.flashcards).map((n) => ({ ...n, kind: 'Recall facts' })),
  ...buildLabs(data.labs).map((n) => ({ ...n, kind: 'Command practice' })),
];
notes.push(buildIndex(notes));

if (EMIT) {
  process.stdout.write(JSON.stringify(notes));
  process.exit(0);
}

const headings = notes.reduce((n, x) => n + (x.content.match(/^## /gm)?.length || 0), 0);
console.log(
  `Knowledge pack: ${notes.length} notes, ${headings} retrievable sections ` +
  `(${data.terms.length} terms, ${data.tools.length} tools, ${data.questions.length} questions, ` +
  `${data.flashcards.length} facts, ${data.labs.length} command tasks).`
);

if (DRY) {
  for (const n of notes) console.log(`  [dry] ${n.relPath} (${n.content.length} chars)`);
  process.exit(0);
}

const { applyWrite, VaultWriteError } = await import('../backend/os/vault/writer.js');
const { getOsConfig } = await import('../backend/os/config.js');
if (!getOsConfig().vault.path) {
  console.error('No vault configured ([vault] path in config/os.toml) — nothing to write.');
  process.exit(1);
}

let written = 0;
const skipped = [];
for (const n of notes) {
  try {
    const r = applyWrite({ relPath: n.relPath, content: n.content, mode: 'create' });
    written++;
    console.log(`  ${r.action.padEnd(9)} ${r.path}`);
  } catch (e) {
    // A note the user has edited by hand is theirs — never clobber it.
    if (e instanceof VaultWriteError) skipped.push(`${n.relPath}: ${e.message}`);
    else throw e;
  }
}
console.log(`\nWrote ${written}/${notes.length} notes.`);
if (skipped.length) {
  console.log(`Skipped ${skipped.length} (edited outside HQ — left alone):`);
  for (const s of skipped) console.log(`  - ${s}`);
}

// Index + embed so the pack is retrievable immediately rather than whenever the
// app next boots. The embed queue is async; wait for it to drain.
const { rescan } = await import('../backend/os/vault/index.js');
const { initVectorTable, scheduleEmbedQueue, status } = await import('../backend/os/vault/store.js');
// Vectors need the embedder child-process host, which normally only server.js
// starts (see embed-host.js — it must stay out of every graph app/ can reach).
// Without it the pack indexes into FTS but embeds nothing, so semantic recall
// stays dark until the next app boot; start it here the same way server.js does.
const { startEmbedderHost } = await import('../backend/os/vault/embed-host.js');
startEmbedderHost();
initVectorTable();
const s = await rescan();
console.log(`Indexed: ${s.notes} notes, ${s.chunks} chunks (vectors enabled: ${s.vectors}).`);

if (s.vectors) {
  scheduleEmbedQueue();
  const { db } = await import('../backend/os/db.js');
  const left = () => db.prepare('SELECT COUNT(*) c FROM os_vault_chunks WHERE embedded = 0').get().c;
  let last = -1;
  for (let i = 0; i < 600 && left() > 0; i++) {
    const n = left();
    if (n !== last) { process.stdout.write(`\r  embedding… ${n} chunks left   `); last = n; }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`\r  embedding complete — ${status().embedded}/${status().chunks} chunks vectorized.`);
}
