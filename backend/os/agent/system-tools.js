// The mediated host-capability layer — Jarvis's access to your actual machine.
// This is the powerful, dangerous surface, so every tool here is gated four ways
// (none of which live only in this file):
//   1. [agent.system] enabled ......... master switch (kernel gate)
//   2. clean session .................. refused if the conversation has touched
//                                       untrusted content (kernel taint wall)
//   3. per-capability config .......... allow_write / allow_exec (checked below)
//   4. confirmation ................... every write/exec asks first (kernel)
// Plus: all file paths are confined to root_dirs (default: your home folder),
// symlink escapes are rejected, there is NO delete tool (move, don't destroy),
// and every action emits an audit event.
//
// access: 'system' routes through the kernel's canUseTool gate (NEVER pre-
// approved via allowedTools). systemKind: 'read' | 'write' | 'exec' tells the
// kernel whether to confirm ('read' runs straight; 'write'/'exec' confirm).
import { readFileSync, writeFileSync, appendFileSync, readdirSync, statSync, existsSync,
         mkdirSync, renameSync, copyFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { getOsConfig } from '../config.js';
import { emit } from '../events.js';

const strict = (properties, required = []) => ({
  type: 'object', properties, required, additionalProperties: false,
});

const clip = (s, n = 40000) => (s && s.length > n ? s.slice(0, n) + '\n…(truncated)' : (s || ''));

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function roots() {
  const cfg = getOsConfig().agent.system.root_dirs;
  const list = cfg && cfg.length ? cfg : [os.homedir()];
  return list.map((r) => path.resolve(expandHome(r)));
}

// Resolve a user-supplied path and PROVE it stays inside an allowed root.
// realpath defeats symlink escapes: we realpath the nearest existing ancestor
// (a new file doesn't exist yet) and require it to sit within a realpath'd root.
function safePath(rel, { mustExist = false } = {}) {
  if (!rel || typeof rel !== 'string') throw new Error('path is required');
  const abs = path.resolve(expandHome(rel));
  let probe = abs;
  while (!existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = existsSync(probe) ? realpathSync(probe) : probe;
  const inside = roots().some((root) => {
    const rr = existsSync(root) ? realpathSync(root) : root;
    return real === rr || real.startsWith(rr + path.sep);
  });
  if (!inside) throw new Error(`Path is outside the allowed roots (${roots().join(', ')}).`);
  if (mustExist && !existsSync(abs)) throw new Error(`No such path: ${abs}`);
  return abs;
}

const audit = (kind, payload) =>
  emit({ source: 'system', kind, actor: 'agent', payload });

export const SYSTEM_TOOLS = [
  // ---- read (no confirmation; path confinement is the gate) -----------------
  {
    name: 'list_dir', access: 'system', systemKind: 'read',
    description:
      'List the files and folders in a directory on your computer (within the allowed roots). ' +
      'Use for "what\'s in my Downloads", "show me my Documents".',
    input_schema: strict({ path: { type: 'string', description: 'Directory path (absolute, or ~ for home).' } }, ['path']),
    run({ path: p }) {
      const abs = safePath(p, { mustExist: true });
      if (!statSync(abs).isDirectory()) return { error: 'That is a file, not a directory — use read_file.' };
      const entries = readdirSync(abs, { withFileTypes: true }).slice(0, 1000).map((d) => {
        const row = { name: d.name, type: d.isDirectory() ? 'dir' : 'file' };
        if (d.isFile()) { try { row.size = statSync(path.join(abs, d.name)).size; } catch { /* skip */ } }
        return row;
      });
      audit('system.dir_listed', { path: abs, count: entries.length });
      return { path: abs, count: entries.length, entries };
    },
  },

  {
    name: 'read_file', access: 'system', systemKind: 'read',
    description: 'Read a text file from your computer (within the allowed roots). Large files are truncated.',
    input_schema: strict({ path: { type: 'string', description: 'File path (absolute, or ~ for home).' } }, ['path']),
    run({ path: p }) {
      const abs = safePath(p, { mustExist: true });
      const st = statSync(abs);
      if (st.isDirectory()) return { error: 'That is a directory — use list_dir.' };
      if (st.size > 5_000_000) return { error: `File is ${(st.size / 1e6).toFixed(1)}MB — too large to read.` };
      const text = readFileSync(abs, 'utf8');
      audit('system.file_read', { path: abs, bytes: st.size });
      return { path: abs, bytes: st.size, truncated: text.length > 40000, content: clip(text) };
    },
  },

  {
    name: 'system_info', access: 'system', systemKind: 'read',
    description: 'Basic facts about this computer: OS, hostname, CPU, memory, uptime.',
    input_schema: strict({}),
    run() {
      audit('system.info_read', {});
      return {
        platform: os.platform(), release: os.release(), arch: os.arch(), hostname: os.hostname(),
        cpus: os.cpus().length,
        mem_total_gb: +(os.totalmem() / 1e9).toFixed(1),
        mem_free_gb: +(os.freemem() / 1e9).toFixed(1),
        uptime_h: +(os.uptime() / 3600).toFixed(1),
        home: os.homedir(),
      };
    },
  },

  // ---- write (allow_write + confirmation; never deletes) --------------------
  {
    name: 'write_file', access: 'system', systemKind: 'write',
    description:
      'Create, overwrite, or append to a text file on your computer (within the allowed roots). ' +
      'Overwrite keeps a .hqbak backup of the previous contents.',
    input_schema: strict({
      path: { type: 'string', description: 'File path (absolute, or ~ for home).' },
      content: { type: 'string' },
      mode: { type: 'string', enum: ['create', 'overwrite', 'append'] },
    }, ['path', 'content']),
    summarize(i) {
      const m = i.mode || 'create';
      return `${m === 'append' ? 'Append to' : m === 'overwrite' ? 'Overwrite' : 'Create'} file ${i.path} (${i.content.length} chars)`;
    },
    run(i) {
      if (!getOsConfig().agent.system.allow_write) {
        return { error: 'File writing is off ([agent.system] allow_write = false).' };
      }
      const abs = safePath(i.path);
      const mode = i.mode || 'create';
      const exists = existsSync(abs);
      if (mode === 'create' && exists) return { error: 'File already exists — use mode "overwrite" or "append".' };
      mkdirSync(path.dirname(abs), { recursive: true });
      let backup = null;
      if (mode === 'overwrite' && exists) { backup = abs + '.hqbak'; copyFileSync(abs, backup); }
      if (mode === 'append') appendFileSync(abs, i.content); else writeFileSync(abs, i.content);
      audit('system.file_written', { path: abs, mode, bytes: i.content.length, backup });
      return { ok: true, path: abs, mode, backup };
    },
  },

  {
    name: 'move_file', access: 'system', systemKind: 'write',
    description: 'Move or rename a file or folder within the allowed roots. (There is no delete — move unwanted things to a trash folder instead.)',
    input_schema: strict({
      from: { type: 'string', description: 'Source path.' },
      to: { type: 'string', description: 'Destination path.' },
    }, ['from', 'to']),
    summarize: (i) => `Move ${i.from} → ${i.to}`,
    run(i) {
      if (!getOsConfig().agent.system.allow_write) {
        return { error: 'File writing is off ([agent.system] allow_write = false).' };
      }
      const from = safePath(i.from, { mustExist: true });
      const to = safePath(i.to);
      if (existsSync(to)) return { error: 'Destination already exists.' };
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to);
      audit('system.file_moved', { from, to });
      return { ok: true, from, to };
    },
  },

  // ---- exec (allow_exec + confirmation) — the real "root" -------------------
  {
    name: 'open_app', access: 'system', systemKind: 'exec',
    description: 'Open an application, file, or URL with its default program — like double-clicking it. Requires allow_exec.',
    input_schema: strict({
      target: { type: 'string', description: 'An app name (e.g. "notepad"), a file path, or a URL.' },
    }, ['target']),
    summarize: (i) => `Open “${i.target}”`,
    async run(i) {
      if (!getOsConfig().agent.system.allow_exec) {
        return { error: 'Launching apps is off ([agent.system] allow_exec = false).' };
      }
      const { default: open, openApp } = await import('open');
      const t = i.target.trim();
      const looksLikePathOrUrl = /[\\/]/.test(t) || /^[a-z]+:\/\//i.test(t) || existsSync(expandHome(t));
      try {
        if (looksLikePathOrUrl) await open(t);
        else await openApp(t);
      } catch (e) {
        return { error: `Could not open “${t}”: ${e.message}` };
      }
      audit('system.app_opened', { target: t });
      return { ok: true, target: t };
    },
  },

  {
    name: 'run_command', access: 'system', systemKind: 'exec',
    description:
      'Run a shell command on your computer and return its output. This is the most powerful tool — ' +
      'it requires allow_exec, runs only in a clean (no-web) conversation, and always asks first. ' +
      'Use for anything the other tools can\'t do.',
    input_schema: strict({
      command: { type: 'string', description: 'The command line to run.' },
      cwd: { type: 'string', description: 'Working directory (within allowed roots). Defaults to home.' },
    }, ['command']),
    summarize: (i) => `Run command: ${i.command}${i.cwd ? `  (in ${i.cwd})` : ''}`,
    run(i) {
      if (!getOsConfig().agent.system.allow_exec) {
        return { error: 'Running commands is off ([agent.system] allow_exec = false).' };
      }
      const cwd = i.cwd ? safePath(i.cwd, { mustExist: true }) : os.homedir();
      const r = spawnSync(i.command, {
        cwd, shell: true, encoding: 'utf8', timeout: 30000,
        maxBuffer: 1 << 20, windowsHide: true,
      });
      const timedOut = r.error && r.error.code === 'ETIMEDOUT';
      audit('system.command_run', { command: i.command, cwd, exit: r.status, timed_out: Boolean(timedOut) });
      if (r.error && !timedOut) return { error: r.error.message };
      return {
        command: i.command, cwd, exit: r.status ?? null, timed_out: Boolean(timedOut),
        stdout: clip(r.stdout), stderr: clip(r.stderr),
      };
    },
  },
];

// Exposed for tests: the path guard is the load-bearing safety check.
export const _test = { safePath, expandHome, roots };
