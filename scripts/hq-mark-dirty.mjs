// PostToolUse hook — mark HQ "dirty" when Claude edits an HQ source file (or
// edits config/os.toml via a Bash/node command), so the Stop hook knows to
// rebuild + relaunch the app. Reads the tool event JSON on stdin. NEVER throws:
// a hook must not break the turn.
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const marker = path.join(root, 'data', '.autorestart-dirty');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const ev = JSON.parse(raw || '{}');
    const ti = ev.tool_input || {};
    const fp = String(ti.file_path || '');
    const cmd = String(ti.command || '');
    // An Edit/Write to a file under this repo (but not build output, deps, data,
    // or git) — those are the changes that need a rebuild + relaunch. Compare
    // slash-insensitively so it holds regardless of path separator direction.
    const norm = (s) => s.replace(/\\/g, '/').toLowerCase();
    const underHq = fp && norm(fp).startsWith(norm(root) + '/');
    const buildIrrelevant = /[\\/](node_modules|\.next|\.git|data)[\\/]/i.test(fp);
    const isSourceEdit = underHq && !buildIrrelevant;
    // config/os.toml is edited via `node -e` in Bash (per the repo's UTF-8 rule).
    const isConfigBash = /os\.toml/i.test(cmd);
    if (isSourceEdit || isConfigBash) {
      mkdirSync(path.dirname(marker), { recursive: true });
      writeFileSync(marker, new Date().toISOString());
    }
  } catch { /* never break the turn */ }
});
