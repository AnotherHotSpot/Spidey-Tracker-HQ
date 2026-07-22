// The review queue. Low-confidence diffs land here; the user approves, edits,
// or rejects each. Approval applies the diff AND becomes an event the next
// distillation run sees. Rejection is recorded and feeds suppression — a
// proposal rejected enough times stops being re-proposed. This is how the
// brain learns from being corrected, not just from raw usage.
import { db } from '../db.js';
import { emit } from '../events.js';
import { applyDiff } from './distill.js';
import { adjustPattern, renderToVault, recordRejectionSuppression, getPattern } from './store.js';
import { normalizeText } from './validate.js';

const rowDiff = (r) => r && { ...r, evidence: JSON.parse(r.evidence_json || '[]') };

export function pendingDiffs() {
  return db.prepare(`SELECT * FROM os_brain_diffs WHERE status='pending' ORDER BY confidence DESC, id`)
    .all().map(rowDiff);
}

export function violations(limit = 50) {
  return db.prepare('SELECT * FROM os_brain_violations ORDER BY id DESC LIMIT ?').all(limit);
}

/** Approve (optionally with edits to text/category/confidence), then apply. */
export async function approveDiff(id, edits = {}) {
  const d = rowDiff(db.prepare(`SELECT * FROM os_brain_diffs WHERE id=? AND status='pending'`).get(id));
  if (!d) return { error: 'no such pending diff' };
  const merged = {
    op: d.op,
    tier: d.tier,
    target_id: d.target_id,
    text: edits.text ?? d.text,
    category: edits.category ?? d.category,
    confidence: edits.confidence ?? d.confidence,
    evidence: d.evidence,
    rationale: d.rationale,
  };
  const result = await applyDiff(merged);
  db.prepare(`UPDATE os_brain_diffs SET status='approved', resolved_at=strftime('%Y-%m-%d %H:%M:%S','now','localtime') WHERE id=?`).run(id);
  emit({ source: 'brain', kind: 'brain.diff_approved', actor: 'user',
    payload: { op: d.op, text: merged.text, edited: Object.keys(edits).length > 0 } });
  await renderToVault();
  return { ok: true, applied: result ? true : false };
}

/** Reject: record it, feed suppression, never apply. */
export async function rejectDiff(id) {
  const d = rowDiff(db.prepare(`SELECT * FROM os_brain_diffs WHERE id=? AND status='pending'`).get(id));
  if (!d) return { error: 'no such pending diff' };
  db.prepare(`UPDATE os_brain_diffs SET status='rejected', resolved_at=strftime('%Y-%m-%d %H:%M:%S','now','localtime') WHERE id=?`).run(id);
  let rejections = 0;
  if (d.text) rejections = recordRejectionSuppression(normalizeText(d.text));
  emit({ source: 'brain', kind: 'brain.diff_rejected', actor: 'user',
    payload: { op: d.op, text: d.text?.slice(0, 80), rejections } });
  return { ok: true, rejections };
}

/**
 * Falsifiability control from the brain UI: the user agrees or disagrees with
 * an already-applied pattern. Disagree decays its confidence (and retires it
 * below threshold); the event is also seen by the next distillation run.
 */
export async function judgePattern(id, agree) {
  const before = getPattern(id);
  if (!before) return { error: 'no such pattern' };
  const after = adjustPattern(id, agree ? 'strengthen' : 'weaken', { actor: 'user', reason: 'user judgment' });
  if (!agree && before.text) recordRejectionSuppression(normalizeText(before.text));
  await renderToVault();
  return {
    ok: true,
    confidence_before: Math.round(before.confidence * 100) / 100,
    confidence_after: Math.round(after.confidence * 100) / 100,
    status: after.status,
  };
}
