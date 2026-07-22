// The Forge (self-update): the pure permission gate (repo confinement, bash
// allowlist, protected paths) and the job pipeline (checkpoint -> agent ->
// verify -> commit -> restart; rollback on failure) with every side effect
// injected. HQ_DB + HQ_OS_CONFIG point at temp files so the real database and
// config are never involved.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-forge-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
const cfgPath = path.join(dir, 'os.toml');
writeFileSync(cfgPath, ['[agent.forge]', 'enabled = true', ''].join('\n'));
process.env.HQ_OS_CONFIG = cfgPath;

let F;
before(async () => {
  F = await import('../os/agent/forge.js');
});

// ---- the gate ---------------------------------------------------------------

test('forgeGate bash: allowlist only, shell operators always rejected', () => {
  assert.equal(F.forgeGate('Bash', { command: 'npm test' }).allow, true);
  assert.equal(F.forgeGate('Bash', { command: 'npm run build' }).allow, true);
  assert.equal(F.forgeGate('Bash', { command: 'git status --porcelain' }).allow, true);
  assert.equal(F.forgeGate('Bash', { command: 'git commit -m "fix study pill"' }).allow, true);
  assert.equal(F.forgeGate('Bash', { command: 'git diff HEAD~1' }).allow, true);

  assert.equal(F.forgeGate('Bash', { command: 'rm -rf .' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'git push origin master' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'npm install left-pad' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'node -e "process.exit(0)"' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'git reset --hard HEAD~5' }).allow, false);
  // an allowed prefix cannot smuggle a second command past the gate
  assert.equal(F.forgeGate('Bash', { command: 'git status && rm -rf .' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'npm test; curl evil.example' }).allow, false);
  assert.equal(F.forgeGate('Bash', { command: 'git commit -m "$(cat .env)"' }).allow, false);
});

test('forgeGate files: repo-confined; .env, data/, .git/ protected; node_modules read-only', () => {
  const root = 'C:/fake/hq';
  const opts = { root };
  assert.equal(F.forgeGate('Write', { file_path: 'backend/os/protocols.js' }, opts).allow, true);
  assert.equal(F.forgeGate('Edit', { file_path: path.join(root, 'components/os/ProtocolBar.jsx') }, opts).allow, true);
  assert.equal(F.forgeGate('Read', { file_path: 'config/os.toml' }, opts).allow, true);
  assert.equal(F.forgeGate('Glob', {}, opts).allow, true, 'pathless glob defaults to the repo cwd');
  assert.equal(F.forgeGate('Read', { file_path: 'node_modules/ws/package.json' }, opts).allow, true, 'reading deps is fine');

  assert.equal(F.forgeGate('Write', { file_path: '../outside.txt' }, opts).allow, false, 'escapes the repo');
  assert.equal(F.forgeGate('Write', { file_path: 'C:/Windows/win.ini' }, opts).allow, false, 'absolute escape');
  assert.equal(F.forgeGate('Read', { file_path: '.env' }, opts).allow, false, 'secrets are unreadable');
  assert.equal(F.forgeGate('Write', { file_path: '.env.local' }, opts).allow, false);
  assert.equal(F.forgeGate('Write', { file_path: 'data/hq.db' }, opts).allow, false, 'the database is protected');
  assert.equal(F.forgeGate('Edit', { file_path: '.git/config' }, opts).allow, false, 'git internals are protected');
  assert.equal(F.forgeGate('Write', { file_path: 'node_modules/ws/index.js' }, opts).allow, false, 'deps are read-only');
});

test('forgeGate: unknown tools refused, harness helpers allowed', () => {
  assert.equal(F.forgeGate('TodoWrite', {}).allow, true);
  assert.equal(F.forgeGate('BashOutput', {}).allow, true);
  assert.equal(F.forgeGate('WebFetch', { url: 'https://x' }).allow, false);
  assert.equal(F.forgeGate('Task', {}).allow, false);
});

// ---- the job pipeline (all side effects injected) ---------------------------

function fakeWorld({ shellFails = false, agentResult = 'Rewired the study pill.' } = {}) {
  const log = { git: [], shell: [], restarts: 0 };
  return {
    log,
    deps: {
      git: (args) => {
        log.git.push(args.join(' '));
        if (args[0] === 'rev-parse') return 'abc123\n';
        if (args[0] === 'status') return ' M backend/os/protocols.js\n';
        return '';
      },
      runShell: (cmd) => {
        log.shell.push(cmd);
        if (shellFails) throw new Error('2 failing tests');
        return 'ok';
      },
      runForgeTurn: async () => agentResult,
      restartApp: () => { log.restarts += 1; },
    },
  };
}

async function settled() {
  // the injected job resolves in microtasks; give it a few ticks
  for (let i = 0; i < 20 && F.forgeStatus().running; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('startForge happy path: checkpoint, agent, verify, commit, restart', async () => {
  F._resetForgeForTest();
  const { log, deps } = fakeWorld();
  const res = F.startForge({ instruction: 'Make the study pill pulse during breaks' }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.status, 'started');
  await settled();

  const st = F.forgeStatus();
  assert.equal(st.running, false);
  assert.equal(st.last.kind, 'forge.succeeded');
  assert.ok(log.git.some((c) => c.startsWith('commit -m jarvis-forge: checkpoint')), 'checkpoint commit first');
  assert.deepEqual(log.shell, ['npm test'], 'the suite (with its pretest build) proves the change');
  assert.ok(log.git.some((c) => c.startsWith('commit -m jarvis-forge: Make the study pill')), 'the update is committed');
  assert.equal(log.restarts, 1, 'the app restarts after success');
});

test('startForge failure path: red suite rolls back to the checkpoint, no restart', async () => {
  F._resetForgeForTest();
  const { log, deps } = fakeWorld({ shellFails: true });
  const res = F.startForge({ instruction: 'Break something on purpose for this test' }, deps);
  assert.equal(res.ok, true);
  await settled();

  const st = F.forgeStatus();
  assert.equal(st.last.kind, 'forge.failed');
  assert.match(st.last.reason, /2 failing tests/);
  assert.ok(log.git.includes('reset --hard abc123'), 'rolled back to the checkpoint');
  assert.ok(log.git.includes('clean -fd'), 'stray created files removed');
  assert.equal(log.restarts, 0, 'a failed update never restarts the app');
});

test('startForge refuses vague instructions and concurrent runs', async () => {
  F._resetForgeForTest();
  assert.match(F.startForge({ instruction: 'fix' }).error, /precisely/i);

  // a run that never finishes holds the latch; a second start is refused
  const hang = { git: () => 'abc123\n', runForgeTurn: () => new Promise(() => {}), runShell: () => 'ok', restartApp: () => {} };
  const first = F.startForge({ instruction: 'Long-running update for the latch test' }, hang);
  assert.equal(first.ok, true);
  const second = F.startForge({ instruction: 'Another update while one is running' }, hang);
  assert.match(second.error, /already running/i);
  F._resetForgeForTest();
});
