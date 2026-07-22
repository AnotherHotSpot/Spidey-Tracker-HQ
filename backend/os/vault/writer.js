// The vault write path — the sacred rules, enforced in code:
//   * HQ writes ONLY under the vault's HQ/ folder. Never anywhere else.
//   * HQ never deletes. It may append to or overwrite ONLY files it created
//     (tracked in os_vault_writes — and even then, an outside edit to that
//     file since our last write blocks the overwrite).
//   * Every write is proposed with a diff preview first (the mutate-tool
//     confirmation flow carries it); writes here assume approval happened.
//   * If the vault is git-backed, batch writes are preceded by a commit.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { db } from '../db.js';
import { sha1 } from './parse.js';
import { emit } from '../events.js';
import { getOsConfig } from '../config.js';

export const HQ_FOLDER = 'HQ';

export class VaultWriteError extends Error {}

function vaultPath() {
  const p = getOsConfig().vault.path;
  if (!p) throw new VaultWriteError('No vault configured (vault.path in config/os.toml).');
  return p;
}

/** Normalize + guard a vault-relative path for writing. */
export function guardWritePath(rel) {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(vaultPath(), clean);
  const hqRoot = path.resolve(vaultPath(), HQ_FOLDER);
  if (abs !== hqRoot && !abs.startsWith(hqRoot + path.sep)) {
    throw new VaultWriteError(`HQ only writes inside the vault's ${HQ_FOLDER}/ folder (got: ${rel}).`);
  }
  if (!/\.md$/i.test(abs)) throw new VaultWriteError('HQ only writes .md notes.');
  return { abs, rel: clean };
}

function weCreated(rel) {
  return Boolean(db.prepare(
    `SELECT 1 FROM os_vault_writes WHERE path = ? AND action = 'create' LIMIT 1`
  ).get(rel));
}

function lastWrittenHash(rel) {
  const row = db.prepare(
    'SELECT hash FROM os_vault_writes WHERE path = ? ORDER BY rowid DESC LIMIT 1'
  ).get(rel);
  return row?.hash ?? null;
}

/** Preview a write without touching disk: {action, path, diff} for the card. */
export function previewWrite({ relPath, content, mode = 'create' }) {
  const { abs, rel } = guardWritePath(relPath);
  const exists = existsSync(abs);

  if (mode === 'create' && exists) {
    if (!weCreated(rel)) {
      throw new VaultWriteError(`${rel} exists and HQ did not create it — refusing to touch it.`);
    }
    const current = readFileSync(abs, 'utf8');
    if (lastWrittenHash(rel) !== sha1(current)) {
      throw new VaultWriteError(
        `${rel} was edited outside HQ since the last HQ write — refusing to overwrite. Append instead, or move the edit.`
      );
    }
    return { action: 'overwrite', rel, abs, diff: diffLines(current, content) };
  }
  if (mode === 'append') {
    if (!exists) return { action: 'create', rel, abs, diff: diffLines('', content) };
    return {
      action: 'append', rel, abs,
      diff: content.split('\n').map((l) => `+ ${l}`).join('\n'),
    };
  }
  return { action: 'create', rel, abs, diff: diffLines('', content) };
}

/** Execute a previously previewed (and approved) write. */
export function applyWrite({ relPath, content, mode = 'create' }) {
  const preview = previewWrite({ relPath, content, mode }); // re-guard at write time
  gitCommitIfBacked(`hq-os: before writing ${preview.rel}`);
  mkdirSync(path.dirname(preview.abs), { recursive: true });

  let finalContent;
  if (preview.action === 'append') {
    appendFileSync(preview.abs, (readFileSync(preview.abs, 'utf8').endsWith('\n') ? '' : '\n') + content);
    finalContent = readFileSync(preview.abs, 'utf8');
  } else {
    writeFileSync(preview.abs, content);
    finalContent = content;
  }
  db.prepare('INSERT INTO os_vault_writes (path, action, hash) VALUES (?,?,?)')
    .run(preview.rel, preview.action === 'append' ? 'append' : 'create', sha1(finalContent));
  emit({
    source: 'vault', kind: `vault.note_${preview.action === 'append' ? 'appended' : 'written'}`,
    actor: 'agent', ref: { type: 'note', id: preview.rel },
    payload: { path: preview.rel, bytes: Buffer.byteLength(finalContent) },
  });
  return { path: preview.rel, action: preview.action };
}

// Simple line diff for the confirmation card (no dependency): for creates the
// whole body is additions; for overwrites show removed/added lines.
function diffLines(before, after) {
  if (!before) return after.split('\n').map((l) => `+ ${l}`).join('\n');
  const b = before.split('\n');
  const a = after.split('\n');
  const out = [];
  const max = Math.max(b.length, a.length);
  for (let i = 0; i < max; i++) {
    if (b[i] === a[i]) continue;
    if (b[i] !== undefined) out.push(`- ${b[i]}`);
    if (a[i] !== undefined) out.push(`+ ${a[i]}`);
  }
  return out.join('\n');
}

function gitCommitIfBacked(message) {
  const vp = vaultPath();
  if (!existsSync(path.join(vp, '.git'))) return false;
  try {
    execFileSync('git', ['add', '-A'], { cwd: vp, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', message, '--allow-empty'], { cwd: vp, stdio: 'pipe' });
    return true;
  } catch (e) {
    console.warn('[os/vault] git commit before write failed:', e.message);
    return false;
  }
}
