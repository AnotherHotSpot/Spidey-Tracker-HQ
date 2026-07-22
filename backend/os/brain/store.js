// The brain store: structured facts/patterns are the source of truth; the
// vault notes HQ/Brain/{Facts,Patterns,Retired}.md are rendered from them with
// inline evidence trails. Confidence is monotone and falsifiable:
//   agree/strengthen  -> +0.15 (capped 1), support++
//   disagree/weaken   -> -0.25 (floored 0), contradiction++
//   confidence < 0.3  -> auto-retire (to Retired.md, never deleted)
import { db } from '../db.js';
import { emit } from '../events.js';
import { getOsConfig } from '../config.js';
import { embed } from '../vault/embedder.js';

const RETIRE_BELOW = () => getOsConfig().brain.retire_threshold;

const nowLocal = () =>
  db.prepare(`SELECT strftime('%Y-%m-%d %H:%M:%S','now','localtime') t`).get().t;

// ---- embeddings (small N — store inline, cosine in JS) ------------------------

export async function embedText(text) {
  try {
    const [v] = await embed([text]);
    return JSON.stringify(Array.from(v));
  } catch {
    return null; // embedder unavailable -> retrieval falls back to keywords
  }
}

// ---- facts --------------------------------------------------------------------

export async function addFact({ text, category, confidence = 0.6, evidence = [], rationale = '', actor = 'agent' }) {
  const embedding = await embedText(text);
  const id = db.prepare(
    `INSERT INTO os_brain_facts (text, category, confidence, evidence_json, rationale, embedding)
     VALUES (?,?,?,?,?,?)`
  ).run(text, category, clamp(confidence), JSON.stringify(evidence), rationale, embedding).lastInsertRowid;
  emit({ source: 'brain', kind: 'brain.fact_added', actor, ref: { type: 'fact', id },
    payload: { text, category, confidence, evidence } });
  return getFact(id);
}

export async function reviseFact(id, { text, confidence, evidence, rationale }) {
  const cur = getFact(id);
  if (!cur) return null;
  const newText = text ?? cur.text;
  const embedding = text ? await embedText(newText) : cur.embedding;
  const mergedEv = evidence ? [...new Set([...cur.evidence, ...evidence])] : cur.evidence;
  db.prepare(
    `UPDATE os_brain_facts SET text=?, confidence=?, evidence_json=?, rationale=?, embedding=?, updated_at=? WHERE id=?`
  ).run(newText, clamp(confidence ?? cur.confidence), JSON.stringify(mergedEv),
        rationale ?? cur.rationale, embedding, nowLocal(), id);
  emit({ source: 'brain', kind: 'brain.fact_revised', actor: 'agent', ref: { type: 'fact', id },
    payload: { text: newText } });
  return getFact(id);
}

export function retireFact(id, reason = 'distiller') {
  const cur = getFact(id);
  if (!cur || cur.status === 'retired') return cur;
  db.prepare(`UPDATE os_brain_facts SET status='retired', retired_at=?, updated_at=? WHERE id=?`)
    .run(nowLocal(), nowLocal(), id);
  emit({ source: 'brain', kind: 'brain.fact_retired', actor: 'agent', ref: { type: 'fact', id },
    payload: { text: cur.text, reason } });
  return getFact(id);
}

// ---- patterns (procedural, falsifiable) ---------------------------------------

export async function addPattern({ text, category, confidence = 0.6, evidence = [], rationale = '', actor = 'agent' }) {
  const embedding = await embedText(text);
  const id = db.prepare(
    `INSERT INTO os_brain_rules (text, category, confidence, support, contradiction, evidence_json, rationale, embedding)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(text, category, clamp(confidence), 1, 0, JSON.stringify(evidence), rationale, embedding).lastInsertRowid;
  emit({ source: 'brain', kind: 'brain.pattern_added', actor, ref: { type: 'pattern', id },
    payload: { text, category, confidence } });
  return getPattern(id);
}

/** Adjust a pattern's confidence. delta>0 strengthens (support++), delta<0 weakens (contradiction++). */
export function adjustPattern(id, direction, { actor = 'user', reason = '' } = {}) {
  const cur = getPattern(id);
  if (!cur) return null;
  const strengthen = direction === 'strengthen';
  const confidence = clamp(cur.confidence + (strengthen ? 0.15 : -0.25));
  db.prepare(
    `UPDATE os_brain_rules SET confidence=?, support=support+?, contradiction=contradiction+?, updated_at=? WHERE id=?`
  ).run(confidence, strengthen ? 1 : 0, strengthen ? 0 : 1, nowLocal(), id);
  emit({
    source: 'brain', kind: strengthen ? 'brain.pattern_strengthened' : 'brain.pattern_weakened',
    actor, ref: { type: 'pattern', id },
    payload: { text: cur.text, confidence, reason },
  });
  const updated = getPattern(id);
  if (updated.confidence < RETIRE_BELOW() && updated.status === 'active') {
    retirePattern(id, 'confidence decayed below threshold');
    return getPattern(id);
  }
  return updated;
}

export function retirePattern(id, reason = 'distiller') {
  const cur = getPattern(id);
  if (!cur || cur.status === 'retired') return cur;
  db.prepare(`UPDATE os_brain_rules SET status='retired', retired_at=?, updated_at=? WHERE id=?`)
    .run(nowLocal(), nowLocal(), id);
  emit({ source: 'brain', kind: 'brain.pattern_retired', actor: 'agent', ref: { type: 'pattern', id },
    payload: { text: cur.text, reason } });
  return getPattern(id);
}

// ---- reads --------------------------------------------------------------------

const rowFact = (r) => r && { ...r, evidence: JSON.parse(r.evidence_json || '[]') };
const rowPattern = rowFact;

export const getFact = (id) => rowFact(db.prepare('SELECT * FROM os_brain_facts WHERE id=?').get(id));
export const getPattern = (id) => rowPattern(db.prepare('SELECT * FROM os_brain_rules WHERE id=?').get(id));

export function activeFacts() {
  return db.prepare(`SELECT * FROM os_brain_facts WHERE status='active' ORDER BY confidence DESC, updated_at DESC`)
    .all().map(rowFact);
}
export function activePatterns() {
  return db.prepare(`SELECT * FROM os_brain_rules WHERE status='active' ORDER BY confidence DESC, updated_at DESC`)
    .all().map(rowPattern);
}
export function retiredItems() {
  const f = db.prepare(`SELECT * FROM os_brain_facts WHERE status='retired' ORDER BY retired_at DESC`).all().map(rowFact);
  const p = db.prepare(`SELECT * FROM os_brain_rules WHERE status='retired' ORDER BY retired_at DESC`).all().map(rowPattern);
  return { facts: f, patterns: p };
}

export function brainStats() {
  const one = (sql) => db.prepare(sql).get().c;
  return {
    facts: one(`SELECT COUNT(*) c FROM os_brain_facts WHERE status='active'`),
    patterns: one(`SELECT COUNT(*) c FROM os_brain_rules WHERE status='active'`),
    retired: one(`SELECT COUNT(*) c FROM os_brain_facts WHERE status='retired'`) +
             one(`SELECT COUNT(*) c FROM os_brain_rules WHERE status='retired'`),
    pending_diffs: one(`SELECT COUNT(*) c FROM os_brain_diffs WHERE status='pending'`),
    violations: one(`SELECT COUNT(*) c FROM os_brain_violations`),
    last_run: db.prepare(`SELECT started_at, event_count, proposed, applied, queued, violations
                            FROM os_brain_runs ORDER BY id DESC LIMIT 1`).get() || null,
  };
}

// ---- suppression (repeatedly-rejected proposals) ------------------------------

export function recordRejectionSuppression(normText) {
  const cfg = getOsConfig().brain;
  db.prepare(
    `INSERT INTO os_brain_suppressions (norm_text, rejections, suppressed) VALUES (?,1,0)
     ON CONFLICT(norm_text) DO UPDATE SET rejections = rejections + 1, updated_at=strftime('%Y-%m-%d %H:%M:%S','now','localtime')`
  ).run(normText);
  const row = db.prepare('SELECT rejections FROM os_brain_suppressions WHERE norm_text=?').get(normText);
  if (row.rejections >= cfg.suppress_after_rejections) {
    db.prepare('UPDATE os_brain_suppressions SET suppressed=1 WHERE norm_text=?').run(normText);
  }
  return row.rejections;
}

export function suppressedTexts() {
  return db.prepare('SELECT norm_text FROM os_brain_suppressions WHERE suppressed=1').all().map((r) => r.norm_text);
}

// ---- vault rendering ----------------------------------------------------------

const ev = (ids) => (ids && ids.length ? `<!-- evidence: ${ids.map((i) => 'e:' + i).join(', ')} -->` : '');
const bar = (c) => {
  const n = Math.round(c * 10);
  return '▰'.repeat(n) + '▱'.repeat(10 - n);
};

function frontmatter(generator) {
  return [
    '---', 'source: hq-os', `generated: ${nowLocal().replace(' ', 'T')}`,
    `generator: ${generator}`, 'review: pending', 'tags: [hq/generated, hq/brain]', '---', '',
  ].join('\n');
}

export function renderFactsNote() {
  const facts = activeFacts();
  const byCat = {};
  for (const f of facts) (byCat[f.category] ??= []).push(f);
  const lines = [frontmatter('brain-facts'), '# What HQ knows about you', '',
    '> Distilled from how you actually use HQ. Every line traces to the events that caused it. Correct anything wrong on the [[HQ]] brain page.', ''];
  for (const cat of Object.keys(byCat).sort()) {
    lines.push(`## ${cat}`);
    for (const f of byCat[cat]) {
      lines.push(`- ${f.text}  _(${Math.round(f.confidence * 100)}%)_ ${ev(f.evidence)}`);
    }
    lines.push('');
  }
  if (!facts.length) lines.push('_No facts yet — HQ learns as you use it._');
  return lines.join('\n') + '\n';
}

export function renderPatternsNote() {
  const pats = activePatterns();
  const lines = [frontmatter('brain-patterns'), '# Patterns HQ has noticed', '',
    '> Falsifiable guesses about your routines. Each carries a confidence and a support/contradiction count; when your behavior contradicts one, its confidence decays and it eventually retires.', ''];
  for (const p of pats) {
    lines.push(`- **${p.text}**`);
    lines.push(`  \`${bar(p.confidence)}\` ${Math.round(p.confidence * 100)}% · +${p.support}/−${p.contradiction} ${ev(p.evidence)}`);
  }
  if (!pats.length) lines.push('_No patterns yet._');
  return lines.join('\n') + '\n';
}

export function renderRetiredNote() {
  const { facts, patterns } = retiredItems();
  const lines = [frontmatter('brain-retired'), '# What HQ used to believe', '',
    '> Beliefs HQ dropped — falsified by your behavior or rejected by you. Kept, never deleted, so you can see how its model of you changed.', ''];
  if (patterns.length) {
    lines.push('## Retired patterns');
    for (const p of patterns) lines.push(`- ~~${p.text}~~ _(retired ${p.retired_at}, final ${Math.round(p.confidence * 100)}%)_ ${ev(p.evidence)}`);
    lines.push('');
  }
  if (facts.length) {
    lines.push('## Retired facts');
    for (const f of facts) lines.push(`- ~~${f.text}~~ _(retired ${f.retired_at})_ ${ev(f.evidence)}`);
    lines.push('');
  }
  if (!facts.length && !patterns.length) lines.push('_Nothing retired yet._');
  return lines.join('\n') + '\n';
}

/** Write the three brain notes to the vault (guarded writer; HQ/ only). */
export async function renderToVault() {
  const { getOsConfig } = await import('../config.js');
  if (!getOsConfig().vault.path) return { skipped: 'no vault' };
  const { applyWrite } = await import('../vault/writer.js');
  const out = {};
  for (const [rel, content] of [
    ['HQ/Brain/Facts.md', renderFactsNote()],
    ['HQ/Brain/Patterns.md', renderPatternsNote()],
    ['HQ/Brain/Retired.md', renderRetiredNote()],
  ]) {
    try { out[rel] = applyWrite({ relPath: rel, content, mode: 'create' }).action; }
    catch (e) { out[rel] = `skip: ${e.message}`; }
  }
  return out;
}

function clamp(x) { return Math.max(0, Math.min(1, Number(x) || 0)); }
