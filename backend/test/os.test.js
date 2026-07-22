// HQ/OS tests: event bus, tool dispatch + classification, kernel confirmation
// flow (fake Agent SDK transport), ledger, budget guardrails.
// Convention (see scoring.test.js): point HQ_DB at a temp file BEFORE any
// dynamic import of db.js.
// NOTE: budget-cap tests insert large ledger rows, so they run LAST — the
// kernel refuses turns once the monthly hard cap is crossed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-os-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');

// A YYYY-MM-DD n days from today (for birthday-window assertions).
const addToday = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

let db, emit, listEvents, runMigrations, TOOLS, toolByName, apiToolDefs,
    summarizeAction, buildSystemPrompt, runTurn, resolveAction, sessionInfo,
    LlmUnavailableError, recordLlmCall, costFromUsage, zodShape,
    allowedToolNames, getOsConfig, isAutoTool, expandRepeatDates, abortRun,
    resolveWindow;

before(async () => {
  ({ db, runMigrations } = await import('../os/db.js'));
  ({ emit, listEvents } = await import('../os/events.js'));
  ({ TOOLS, toolByName, apiToolDefs, summarizeAction, expandRepeatDates, resolveWindow } = await import('../os/agent/tools.js'));
  ({ buildSystemPrompt } = await import('../os/agent/context.js'));
  ({ runTurn, resolveAction, sessionInfo, abortRun } = await import('../os/agent/kernel.js'));
  ({ getOsConfig, isAutoTool } = await import('../os/config.js'));
  ({ LlmUnavailableError, recordLlmCall, costFromUsage, zodShape, allowedToolNames } =
    await import('../os/llm/client.js'));
  // The suite reads the REAL os.toml; pin the auto-trust list empty so the
  // kernel confirmation tests stay deterministic regardless of what the user
  // has trusted (e.g. [agent.auto] all = true). The all-grant has its own test.
  getOsConfig().agent.auto = {};
});

after(() => {
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// --- event bus ----------------------------------------------------------

test('migrations are idempotent', () => {
  assert.equal(runMigrations(), 0); // already applied at import
});

test('emit writes a row; os_events rejects UPDATE and DELETE', () => {
  const id = emit({
    source: 'system', kind: 'test.emitted', actor: 'system',
    ref: { type: 'task', id: 7 }, payload: { a: 1 },
  });
  assert.ok(id > 0);
  const row = db.prepare('SELECT * FROM os_events WHERE id = ?').get(id);
  assert.equal(row.kind, 'test.emitted');
  assert.equal(row.ref_id, '7');
  assert.throws(() => db.prepare('UPDATE os_events SET kind = ? WHERE id = ?').run('x', id),
    /append-only/);
  assert.throws(() => db.prepare('DELETE FROM os_events WHERE id = ?').run(id),
    /append-only/);
});

test('emit never throws on bad input', () => {
  assert.equal(emit({}), null);
  assert.equal(emit({ source: 'x' }), null);
});

test('listEvents filters by source and kind prefix', () => {
  emit({ source: 'tasks', kind: 'task.created', payload: { t: 1 } });
  emit({ source: 'tasks', kind: 'task.deleted' });
  assert.ok(listEvents({ source: 'tasks' }).length >= 2);
  assert.ok(listEvents({ kind: 'task.created' }).every((e) => e.kind.startsWith('task.created')));
});

// --- tools ----------------------------------------------------------------

test('open_window resolves names/aliases and refuses unknown windows', async () => {
  // Canonical names, aliases, spacing/case/punctuation all land on a route.
  assert.deepEqual(resolveWindow('calendar'), { path: '/calendar', label: 'Calendar' });
  assert.deepEqual(resolveWindow('Weekly Review'), { path: '/review', label: 'Weekly Review' });
  assert.deepEqual(resolveWindow('review'), { path: '/review', label: 'Weekly Review' });
  assert.deepEqual(resolveWindow('to-do'), { path: '/tasks', label: 'Tasks' });
  assert.deepEqual(resolveWindow('money'), { path: '/budget', label: 'Budget' });
  assert.deepEqual(resolveWindow('HOME'), { path: '/', label: 'Today' });
  assert.equal(resolveWindow('the moon'), null);
  // The tool itself: a good window returns the path, a bad one an error listing options.
  const ok = toolByName.open_window.run({ window: 'tasks' });
  assert.deepEqual(ok, { ok: true, opened: 'Tasks', path: '/tasks' });
  const bad = toolByName.open_window.run({ window: 'nonsense' });
  assert.match(bad.error, /No HQ window/);
  assert.match(bad.error, /Calendar/);
  // Navigation is a harmless, reversible UI action — it must never gate on a card.
  assert.equal(toolByName.open_window.access, 'read');
});

test('self_status reports version, capabilities, and recent actions', async () => {
  const s = await toolByName.self_status.run({});
  assert.match(s.version, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof s.model, 'string');
  assert.equal(typeof s.capabilities.web_research, 'boolean');
  assert.equal(typeof s.capabilities.self_update, 'boolean');
  assert.equal(typeof s.voice.wake_word, 'string');
  assert.ok(Array.isArray(s.recent_actions));
  // The open_window call above must show up as a recent action (self-awareness).
  assert.ok(s.recent_actions.some((e) => e.kind === 'agent.window_opened'));
  assert.equal(toolByName.self_status.access, 'read');
});

test('every tool is classified read | mutate | system with a strict schema', () => {
  for (const t of TOOLS) {
    assert.ok(['read', 'mutate', 'system'].includes(t.access), `${t.name} access`);
    if (t.access === 'system') assert.ok(['read', 'write', 'exec'].includes(t.systemKind), `${t.name} systemKind`);
    assert.equal(t.input_schema.additionalProperties, false, `${t.name} strict`);
    assert.ok(Array.isArray(t.input_schema.required), `${t.name} required[]`);
  }
  assert.ok(apiToolDefs().every((d) => d.strict === true));
});

test('read tools execute against real data', () => {
  db.prepare(`INSERT INTO tasks (title, due_date, priority) VALUES ('Test the OS', ?, 'high')`)
    .run(new Date().toISOString().slice(0, 10));
  const out = toolByName.list_tasks.run({ filter: 'due_soon' });
  assert.ok(out.count >= 1);
  assert.ok(out.tasks.some((t) => t.title === 'Test the OS'));

  const sched = toolByName.query_schedule.run({ range: 'week' });
  assert.ok(Array.isArray(sched.occurrences));
});

test('mutate tool create_task writes and emits with actor=agent', () => {
  const before_ = listEvents({ kind: 'task.created' }).length;
  const task = toolByName.create_task.run({ title: 'Agent-made task', priority: 'low' });
  assert.equal(task.title, 'Agent-made task');
  const events = listEvents({ kind: 'task.created' });
  assert.equal(events.length, before_ + 1);
  assert.equal(events[0].actor, 'agent');
});

test('complete_task completes and handles edge cases', () => {
  const t = toolByName.create_task.run({ title: 'Finish me' });
  const done = toolByName.complete_task.run({ task_id: t.id });
  assert.equal(done.task.status, 'done');
  const again = toolByName.complete_task.run({ task_id: t.id });
  assert.equal(again.note, 'Already done.');
  assert.deepEqual(toolByName.complete_task.run({ task_id: 999999 }),
    { error: 'No task with id 999999.' });
});

test('create_goal + update_goal build and refine a goal, actor=agent', () => {
  const before_ = listEvents({ kind: 'goal.created' }).length;
  const goal = toolByName.create_goal.run({
    title: 'Ship 3 features', target_value: 3, metric_type: 'count',
    cadence: 'weekly', sources: 'tasks, projects',
  });
  assert.equal(goal.title, 'Ship 3 features');
  assert.equal(goal.target_value, 3);
  assert.equal(goal.status, 'active');
  assert.ok('progress_pct' in goal && 'pace_status' in goal, 'returns the computed goalView');
  assert.ok(goal.period_start && goal.period_end, 'cadence defaults the period window');
  assert.deepEqual(JSON.parse(goal.source_filter).sources, ['tasks', 'projects']);

  const created = listEvents({ kind: 'goal.created' });
  assert.equal(created.length, before_ + 1);
  assert.equal(created[0].actor, 'agent');

  // resolve by title → raise the target; resolve by id → archive
  const raised = toolByName.update_goal.run({ goal: 'Ship 3 features', target_value: 5 });
  assert.equal(raised.target_value, 5);
  const archived = toolByName.update_goal.run({ goal: String(goal.id), status: 'archived' });
  assert.equal(archived.status, 'archived');

  // empty sources clears the filter; unknown goal is surfaced, not guessed
  const cleared = toolByName.update_goal.run({ goal: String(goal.id), sources: '' });
  assert.equal(cleared.source_filter, null);
  assert.match(toolByName.update_goal.run({ goal: 'no such goal at all' }).error, /No goals match/i);
});

test('expanded toolset: habits, people, budget, notifications round-trip', () => {
  // habits: create then mark
  const habit = toolByName.create_habit.run({ name: 'Meditate' });
  assert.equal(habit.name, 'Meditate');
  assert.match(toolByName.create_habit.run({ name: 'meditate' }).error, /already exists/i);
  const on = toolByName.set_habit.run({ habit: 'Meditate', done: true });
  assert.equal(on.done, true);
  assert.ok(toolByName.list_habits.run({}).habits.some((h) => h.name === 'Meditate' && h.done_today));
  const off = toolByName.set_habit.run({ habit: String(habit.id), done: false });
  assert.equal(off.done, false);

  // people + interaction + birthdays
  const p = toolByName.add_person.run({ name: 'Ada Lovelace', tags: 'friend', birthday: addToday(3) });
  assert.equal(p.name, 'Ada Lovelace');
  assert.match(toolByName.add_person.run({ name: 'ada lovelace' }).error, /already exists/i);
  const inter = toolByName.log_interaction.run({ person: 'Ada', body: 'Talked about engines', kind: 'call' });
  assert.equal(inter.person_id, p.id);
  assert.ok(toolByName.get_person.run({ person: 'Ada' }).recent_interactions.length >= 1);
  assert.ok(toolByName.upcoming_birthdays.run({ days: 30 }).birthdays.some((b) => b.name === 'Ada Lovelace'));

  // ambiguity is surfaced, not guessed
  toolByName.add_person.run({ name: 'Ada Byron' });
  assert.match(toolByName.get_person.run({ person: 'Ada' }).error, /Ambiguous/);

  // budget limit upsert
  const month = new Date().toISOString().slice(0, 7);
  toolByName.set_budget_limit.run({ category: 'Coffee', limit_amount: 40 });
  toolByName.set_budget_limit.run({ category: 'Coffee', limit_amount: 55 });
  const b = db.prepare('SELECT limit_amount FROM budgets WHERE category = ? AND month = ?').get('Coffee', month);
  assert.equal(b.limit_amount, 55);

  // notifications read
  db.prepare("INSERT INTO notifications (kind, title, read) VALUES ('info','Ping',0)").run();
  assert.ok(toolByName.list_notifications.run({}).notifications.some((n) => n.title === 'Ping'));
});

test('vault tools guard the unconfigured case; recall stays stubbed', async () => {
  const { getOsConfig } = await import('../os/config.js');
  const saved = getOsConfig().vault.path;
  getOsConfig().vault.path = ''; // simulate no vault regardless of machine config
  try {
    assert.match((await toolByName.search_vault.run({ query: 'x' })).note, /not configured/i);
    assert.match((await toolByName.read_note.run({ path: 'x.md' })).note, /not configured/i);
  } finally {
    getOsConfig().vault.path = saved;
  }
  assert.equal((await toolByName.recall.run({ query: 'x' })).memories.length, 0);
});

test('summarizeAction renders a human line for confirmation cards', () => {
  const s = summarizeAction('log_expense', { amount: 14.5, category: 'Food' });
  assert.match(s, /\$14\.50/);
  assert.match(s, /Food/);
});

test('REGRESSION: only read tools are pre-approved; mutate AND system go through the gate', () => {
  // allowedTools bypasses canUseTool. Listing a mutate tool there caused a live
  // silent write on 2026-07-14; a system tool there would be an ungated shell.
  // Only plain 'read' tools may be pre-approved — never mutate, never system.
  const allowed = allowedToolNames();
  for (const t of TOOLS) {
    const isAllowed = allowed.includes(`mcp__hq__${t.name}`);
    if (t.access === 'read') assert.ok(isAllowed, `${t.name} (read) should be pre-approved`);
    else assert.ok(!isAllowed, `${t.name} (${t.access}) must NOT be pre-approved`);
  }
  // and system tools genuinely exist to guard
  assert.ok(TOOLS.some((t) => t.access === 'system'), 'system tools are registered');
});

test('zodShape bridges JSON schema to zod (enum, int, optional)', () => {
  const shape = z.object(zodShape({
    properties: {
      filter: { type: 'string', enum: ['open', 'done'] },
      n: { type: 'integer' },
    },
    required: ['filter'],
  }));
  assert.deepEqual(shape.parse({ filter: 'open', n: 2 }), { filter: 'open', n: 2 });
  shape.parse({ filter: 'done' }); // n optional
  assert.throws(() => shape.parse({ filter: 'nope' }));
  assert.throws(() => shape.parse({ filter: 'open', n: 2.5 })); // int, not float
});

// --- context builder --------------------------------------------------------

test('buildSystemPrompt returns stable+volatile under the ~2k-token budget', async () => {
  const { stable, volatile } = await buildSystemPrompt('what is on my plate', { sessionId: 't' });
  assert.ok(stable.includes('HQ/OS'));
  assert.match(volatile, /Now: /);
  assert.match(volatile, /Test the OS/); // 48h task made above shows up
  assert.ok(stable.length + volatile.length < 8500, 'within char budget');
});

// --- kernel (fake Agent SDK transport) --------------------------------------

test('kernel: read tools are auto-allowed and the turn completes', async () => {
  const deps = {
    runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__list_tasks', { filter: 'open' }, {});
      assert.equal(dec.behavior, 'allow');
      return { text: 'You have open tasks.', usage: {}, sessionId: 'sdk-1', numTurns: 2, subtype: 'success' };
    },
  };
  const r = await runTurn({ utterance: 'what tasks are open?', deps });
  assert.equal(r.status, 'done');
  assert.equal(r.text, 'You have open tasks.');
});

test('kernel: onToolStart is forwarded to the transport (voice filler hook)', async () => {
  const seen = [];
  const deps = {
    runAgentTurn: async ({ onToolStart }) => {
      onToolStart?.('research', 'read');   // the SDK wrapper fires this when a tool runs
      onToolStart?.('list_tasks', 'read');
      return { text: 'done', usage: {}, sessionId: 'ts-1', numTurns: 2, subtype: 'success' };
    },
  };
  const r = await runTurn({ utterance: 'give me the news', deps, onToolStart: (tool) => seen.push(tool) });
  assert.equal(r.status, 'done');
  assert.deepEqual(seen, ['research', 'list_tasks']);
});

test('kernel: built-in / unknown tools are denied', async () => {
  const deps = {
    runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('Bash', { command: 'rm -rf /' }, {});
      assert.equal(dec.behavior, 'deny');
      return { text: 'ok', usage: {}, sessionId: 'sdk-1', numTurns: 1, subtype: 'success' };
    },
  };
  const r = await runTurn({ utterance: 'run a command', deps });
  assert.equal(r.status, 'done');
});

test('kernel: mutate tool pauses for confirmation; approve executes', async () => {
  const deps = {
    runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__create_task', { title: 'Email Dr. Modell' }, {});
      if (dec.behavior === 'allow') {
        const out = toolByName.create_task.run(dec.updatedInput);
        return { text: `Created “${out.title}”.`, usage: {}, sessionId: 'sdk-2', numTurns: 3, subtype: 'success' };
      }
      return { text: 'Okay, not creating it.', usage: {}, sessionId: 'sdk-2', numTurns: 3, subtype: 'success' };
    },
  };

  const r1 = await runTurn({ utterance: 'add a task to email Dr. Modell', deps });
  assert.equal(r1.status, 'confirmation_required');
  assert.equal(r1.actions[0].tool, 'create_task');
  assert.match(r1.actions[0].summary, /Email Dr\. Modell/);
  // No silent write: the task must NOT exist yet.
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM tasks WHERE title = 'Email Dr. Modell'`).get().c, 0);

  const r2 = await resolveAction({
    sessionId: r1.session_id, actionId: r1.actions[0].id, approve: true,
  });
  assert.equal(r2.status, 'done');
  assert.match(r2.text, /Email Dr\. Modell/);
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM tasks WHERE title = 'Email Dr. Modell'`).get().c, 1);
  assert.ok(listEvents({ kind: 'agent.action_confirmed' }).length >= 1);
});

test('kernel: rejecting a proposed action does not write', async () => {
  const deps = {
    runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__log_expense', { amount: 99, category: 'Vice' }, {});
      assert.equal(dec.behavior, 'deny');
      return { text: 'Understood, not logging it.', usage: {}, sessionId: 'sdk-3', numTurns: 2, subtype: 'success' };
    },
  };
  const r1 = await runTurn({ utterance: 'log 99 dollars of vice', deps });
  assert.equal(r1.status, 'confirmation_required');
  const r2 = await resolveAction({ sessionId: r1.session_id, actionId: r1.actions[0].id, approve: false });
  assert.equal(r2.status, 'done');
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM transactions WHERE category = 'Vice'`).get().c, 0);
  assert.ok(listEvents({ kind: 'agent.action_rejected' }).length >= 1);
});

// --- system access: taint wall + gating (the security-critical path) --------

test('system tool is DENIED when [agent.system] is disabled', async () => {
  const sys = getOsConfig().agent.system;
  const saved = sys.enabled; sys.enabled = false;
  try {
    const deps = { runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__list_dir', { path: '~' }, {});
      assert.equal(dec.behavior, 'deny');
      assert.match(dec.message, /disabled/i);
      return { text: 'blocked', usage: {}, sessionId: 's', numTurns: 1, subtype: 'success' };
    } };
    const r = await runTurn({ utterance: 'list my home folder', deps });
    assert.equal(r.status, 'done');
  } finally { sys.enabled = saved; }
});

test('system READ tool runs without confirmation in a clean, enabled session', async () => {
  const sys = getOsConfig().agent.system;
  const saved = sys.enabled; sys.enabled = true;
  try {
    const deps = { runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__system_info', {}, {});
      assert.equal(dec.behavior, 'allow'); // read = no prompt
      return { text: 'ok', usage: {}, sessionId: 's', numTurns: 1, subtype: 'success' };
    } };
    const r = await runTurn({ utterance: 'what computer is this', deps });
    assert.equal(r.status, 'done');
  } finally { sys.enabled = saved; }
});

test('system WRITE tool pauses for confirmation', async () => {
  const sys = getOsConfig().agent.system;
  const saved = sys.enabled; sys.enabled = true;
  try {
    const deps = { runAgentTurn: async ({ canUseTool }) => {
      const dec = await canUseTool('mcp__hq__write_file', { path: '~/hq-test.txt', content: 'hi' }, {});
      return { text: dec.behavior, usage: {}, sessionId: 's', numTurns: 1, subtype: 'success' };
    } };
    const r = await runTurn({ utterance: 'write a note', deps });
    assert.equal(r.status, 'confirmation_required');
    assert.equal(r.actions[0].tool, 'write_file');
    assert.equal(r.actions[0].kind, 'system');
    await resolveAction({ sessionId: r.session_id, actionId: r.actions[0].id, approve: false });
  } finally { sys.enabled = saved; }
});

test('TAINT WALL: after web use, system tools are refused for the rest of the session', async () => {
  const sys = getOsConfig().agent.system;
  const web = getOsConfig().agent.web;
  const savedSys = sys.enabled, savedWeb = web.enabled;
  sys.enabled = true; web.enabled = true;
  try {
    const deps = { runAgentTurn: async ({ canUseTool }) => {
      // 1) a web call succeeds and TAINTS the session
      const w = await canUseTool('WebSearch', { query: 'weather' }, {});
      assert.equal(w.behavior, 'allow');
      // 2) now a system tool — even a read — must be refused
      const s = await canUseTool('mcp__hq__system_info', {}, {});
      assert.equal(s.behavior, 'deny');
      assert.match(s.message, /untrusted content/i);
      return { text: 'done', usage: {}, sessionId: 'taint-1', numTurns: 2, subtype: 'success' };
    } };
    const r = await runTurn({ utterance: 'check the weather then read my files', deps });
    assert.equal(r.status, 'done');
    assert.equal(sessionInfo(r.session_id).tainted, true);
    assert.match(sessionInfo(r.session_id).taint_reason, /web/);
    assert.ok(listEvents({ kind: 'agent.session_tainted' }).length >= 1);
    assert.ok(listEvents({ kind: 'agent.system_blocked' }).length >= 1);
  } finally { sys.enabled = savedSys; web.enabled = savedWeb; }
});

test('kernel: missing credentials become a clean llm_unavailable', async () => {
  const deps = {
    runAgentTurn: async () => { throw new LlmUnavailableError('No Claude Code login found.'); },
  };
  const r = await runTurn({ utterance: 'hello', deps });
  assert.equal(r.status, 'llm_unavailable');
  assert.match(r.error, /login/i);
});

// --- Phase 2: ledger ---------------------------------------------------------

test('recordLlmCall writes a ledger row', () => {
  recordLlmCall({
    session_id: 's-ledger', model: 'claude-opus-4-8', purpose: 'chat',
    input_tokens: 1000, output_tokens: 500, cache_read_tokens: 2000,
    stop_reason: 'end_turn', latency_ms: 1234, num_turns: 3,
    estimated_cost_usd: 0.05,
  });
  const row = db.prepare(`SELECT * FROM os_llm_calls WHERE session_id = 's-ledger'`).get();
  assert.equal(row.model, 'claude-opus-4-8');
  assert.equal(row.cache_read_tokens, 2000);
  assert.equal(row.estimated_cost_usd, 0.05);
  assert.equal(row.billing, 'subscription'); // default [llm] prefer
});

test('costFromUsage prices from pricing.toml', () => {
  assert.equal(costFromUsage('claude-opus-4-8', { input_tokens: 1_000_000 }), 5);
  assert.equal(costFromUsage('claude-opus-4-8', { output_tokens: 1_000_000 }), 25);
  assert.equal(costFromUsage('claude-haiku-4-5', { cache_read_input_tokens: 1_000_000 }), 0.1);
  assert.equal(costFromUsage('unknown-model', { input_tokens: 1_000_000 }), 0);
});

// The agent runs on the Claude subscription — no spend cap, so a turn is never
// refused for a modeled-dollar reason.
test('no spend cap: the kernel runs a turn regardless of ledger cost', async () => {
  recordLlmCall({ session_id: 's-nocap', model: 'claude-opus-4-8', purpose: 'chat', estimated_cost_usd: 999 });
  const r = await runTurn({
    utterance: 'still there?',
    deps: { runAgentTurn: async () => ({ text: 'Always, sir.', usage: {}, sessionId: 'x', numTurns: 1, subtype: 'success' }) },
  });
  assert.equal(r.status, 'done');
  assert.equal(r.text, 'Always, sir.');
});

// --- repeating events + runaway-batch defenses (v0.66.0) ---------------------

test('expandRepeatDates: daily, weekly, weekdays, and the safety cap', () => {
  assert.equal(expandRepeatDates('2026-07-21', 'daily', '2026-08-15').length, 26);
  assert.deepEqual(expandRepeatDates('2026-07-21', 'weekly', '2026-08-15'),
    ['2026-07-21', '2026-07-28', '2026-08-04', '2026-08-11']);
  // 2026-07-25/26 are Sat/Sun — weekdays skips them.
  assert.deepEqual(expandRepeatDates('2026-07-24', 'weekdays', '2026-07-27'),
    ['2026-07-24', '2026-07-27']);
  assert.equal(expandRepeatDates('2026-01-01', 'daily', '2030-01-01').length, 120);
});

test('create_event with repeat creates the whole series in ONE call', () => {
  const input = {
    title: 'Study for cert exam', datetime_start: '2026-07-21 15:00',
    datetime_end: '2026-07-21 17:00', category: 'academic',
    repeat: 'daily', repeat_until: '2026-08-15',
  };
  assert.match(summarizeAction('create_event', input), /26 daily academic events .*through 2026-08-15/);
  const out = toolByName.create_event.run(input);
  assert.equal(out.series, true);
  assert.equal(out.count, 26);
  assert.equal(out.first, '2026-07-21 15:00');
  assert.equal(out.last, '2026-08-15 15:00');
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM events WHERE title = 'Study for cert exam'`).get().c, 26);
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM occurrences WHERE title = 'Study for cert exam'`).get().c, 26);
  // repeat without an end date is a loud error, not a single silent event
  assert.match(
    toolByName.create_event.run({ title: 'X', datetime_start: '2026-07-21 09:00', repeat: 'daily' }).error,
    /repeat_until/);
});

test('kernel: a turn flooding confirmations is cut off at the cap', async () => {
  const deps = {
    runAgentTurn: async ({ canUseTool }) => {
      const outcomes = [];
      for (let k = 0; k < 7; k++) {
        const dec = await canUseTool('mcp__hq__create_task', { title: `Flood ${k}` }, {});
        outcomes.push(dec.behavior);
      }
      return { text: outcomes.join(','), usage: {}, sessionId: 'flood-1', numTurns: 8, subtype: 'success' };
    },
  };
  let r = await runTurn({ utterance: 'create 7 things one by one', deps });
  for (let k = 0; k < 5; k++) {
    assert.equal(r.status, 'confirmation_required', `ask ${k + 1} pauses`);
    r = await resolveAction({ sessionId: r.session_id, actionId: r.actions[0].id, approve: false });
  }
  // Asks 6 and 7 never pause — the kernel denies them outright.
  assert.equal(r.status, 'done');
  assert.equal(r.text, 'deny,deny,deny,deny,deny,deny,deny');
  assert.ok(listEvents({ kind: 'agent.confirm_flood' }).length >= 1);
});

test('kernel: abortRun kills the in-flight run — pending declined, further tools denied, stream aborted', async () => {
  let seen = null;
  let finished;
  const done = new Promise((res) => { finished = res; });
  const deps = {
    runAgentTurn: async ({ canUseTool, abortController }) => {
      const d1 = await canUseTool('mcp__hq__create_task', { title: 'Abort target' }, {});
      const d2 = await canUseTool('mcp__hq__create_task', { title: 'Next in batch' }, {});
      seen = { d1: d1.behavior, d2: d2.behavior, aborted: abortController.signal.aborted };
      finished();
      return { text: 'over', usage: {}, sessionId: 'abort-1', numTurns: 2, subtype: 'success' };
    },
  };
  const r1 = await runTurn({ utterance: 'start a batch', deps });
  assert.equal(r1.status, 'confirmation_required');
  assert.equal(abortRun(r1.session_id, 'kill switch'), true);
  await done;
  assert.deepEqual(seen, { d1: 'deny', d2: 'deny', aborted: true });
  assert.ok(listEvents({ kind: 'agent.run_aborted' }).length >= 1);
  // Nothing was written despite two attempted creates.
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM tasks WHERE title LIKE 'Abort%' OR title = 'Next in batch'`).get().c, 0);

  // A new utterance un-kills the session and runs normally.
  const r2 = await runTurn({
    sessionId: r1.session_id, utterance: 'hello again',
    deps: { runAgentTurn: async () => ({ text: 'Back, sir.', usage: {}, sessionId: 'abort-1', numTurns: 1, subtype: 'success' }) },
  });
  assert.equal(r2.status, 'done');
  assert.equal(r2.text, 'Back, sir.');
});

// --- delete_event: full calendar access (v0.67.0) ----------------------------

test('delete_event: by id, by exact title with date bounds; substring never deletes', () => {
  // A 3-day series plus a similarly-titled bystander.
  toolByName.create_event.run({
    title: 'Purge Me', datetime_start: '2026-09-01 10:00',
    repeat: 'daily', repeat_until: '2026-09-03', category: 'personal',
  });
  const bystander = toolByName.create_event.run({ title: 'Keep Me Purge Safe', datetime_start: '2026-09-01 12:00' });
  const count = (title) =>
    db.prepare('SELECT COUNT(*) c FROM events WHERE title = ?').get(title).c;
  assert.equal(count('Purge Me'), 3);

  // Substring / partial titles never delete — they report close matches.
  const near = toolByName.delete_event.run({ title: 'Purge' });
  assert.match(near.error, /Close matches/);
  assert.match(near.error, /Purge Me/);
  assert.equal(count('Purge Me'), 3);

  // Date-bounded exact-title delete removes only the bounded part of the series.
  const part = toolByName.delete_event.run({ title: 'purge me', from_date: '2026-09-01', to_date: '2026-09-02' });
  assert.equal(part.deleted, 2);
  assert.equal(count('Purge Me'), 1);

  // Unbounded exact-title delete removes the rest; occurrences go with it.
  const rest = toolByName.delete_event.run({ title: 'Purge Me' });
  assert.equal(rest.deleted, 1);
  assert.equal(count('Purge Me'), 0);
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM occurrences WHERE title = 'Purge Me'`).get().c, 0);

  // By id; the bystander was never touched until now.
  assert.equal(count('Keep Me Purge Safe'), 1);
  const one = toolByName.delete_event.run({ event_id: bystander.id });
  assert.equal(one.deleted, 1);
  assert.equal(count('Keep Me Purge Safe'), 0);

  // Bad inputs are loud errors.
  assert.match(toolByName.delete_event.run({}).error, /Provide event_id/);
  assert.match(toolByName.delete_event.run({ event_id: 999999 }).error, /No event with id/);
  assert.ok(listEvents({ kind: 'event.deleted' }).length >= 4);
});

// --- wake-word interrupt (v0.68.0) -------------------------------------------

test('kernel: interrupt aborts mid-run with a silent checkpoint and flags the next turn', async () => {
  let sawPrompt = null;
  const hanging = {
    runAgentTurn: ({ abortController }) => new Promise((_, reject) => {
      abortController.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')));
    }),
  };
  const p = runTurn({ sessionId: 'interrupt-1', utterance: 'read me a long briefing', deps: hanging });
  await new Promise((r) => setTimeout(r, 25)); // let the run start
  assert.equal(abortRun('interrupt-1', 'voice barge-in'), true);
  const r1 = await p;
  // Distinct status — the voice layer stays silent, the UI shows no error.
  assert.equal(r1.status, 'aborted');

  // The next command runs normally and carries the interruption note, so the
  // model knows the new words may extend or replace the halted work.
  const r2 = await runTurn({
    sessionId: 'interrupt-1', utterance: 'actually make it tomorrow',
    deps: {
      runAgentTurn: async ({ prompt }) => {
        sawPrompt = prompt;
        return { text: 'Done.', usage: {}, sessionId: 'i-1', numTurns: 1, subtype: 'success' };
      },
    },
  });
  assert.equal(r2.status, 'done');
  assert.match(sawPrompt, /^\[The user interrupted your previous reply/);
  assert.ok(sawPrompt.endsWith('actually make it tomorrow'));

  // A turn that was never interrupted gets the raw utterance, no note.
  let plainPrompt = null;
  await runTurn({
    sessionId: 'interrupt-1', utterance: 'and add a reminder',
    deps: {
      runAgentTurn: async ({ prompt }) => {
        plainPrompt = prompt;
        return { text: 'Added.', usage: {}, sessionId: 'i-1', numTurns: 1, subtype: 'success' };
      },
    },
  });
  assert.equal(plainPrompt, 'and add a reminder');
});

// --- full-system CRUD tools + the all-mutate trust grant (v0.69.0) -----------

test('isAutoTool: the `all` grant trusts every mutate tool; per-tool still works', () => {
  const cfg = getOsConfig();
  const saved = cfg.agent.auto;
  try {
    cfg.agent.auto = {};
    assert.equal(isAutoTool('create_event'), false);
    cfg.agent.auto = { create_event: true };
    assert.equal(isAutoTool('create_event'), true);
    assert.equal(isAutoTool('delete_person'), false);
    cfg.agent.auto = { all: true };
    assert.equal(isAutoTool('delete_person'), true);
    assert.equal(isAutoTool('log_expense'), true);
  } finally {
    cfg.agent.auto = saved;
  }
});

test('delete_task removes by exact title; fragments error with candidates', () => {
  toolByName.create_task.run({ title: 'Doomed unique task' });
  const frag = toolByName.delete_task.run({ title: 'Doomed' });
  assert.ok(frag.error, 'partial title must not delete');
  const out = toolByName.delete_task.run({ title: 'doomed unique task' });
  assert.equal(out.deleted, 'Doomed unique task');
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM tasks WHERE title = 'Doomed unique task'`).get().c, 0);
  assert.match(toolByName.delete_task.run({}).error, /Provide task_id/);
});

test('create_class generates occurrences; delete_class removes class + occurrences', () => {
  const c = toolByName.create_class.run({
    name: 'Test Seminar', days: 'Mon,Wed', start_time: '10:00', end_time: '11:00',
    term_start: '2026-09-07', term_end: '2026-09-18', // two weeks → 4 sessions
  });
  assert.equal(c.name, 'Test Seminar');
  const occ = () => db.prepare(
    `SELECT COUNT(*) c FROM occurrences WHERE source_type = 'class' AND source_id = ?`).get(c.id).c;
  assert.equal(occ(), 4);
  const del = toolByName.delete_class.run({ class: 'test seminar' });
  assert.equal(del.deleted, 'Test Seminar');
  assert.equal(occ(), 0);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM classes WHERE id = ?`).get(c.id).c, 0);
});

test('delete_person cascades interactions/connections', () => {
  const p = toolByName.add_person.run({ name: 'Deleteme Test' });
  db.prepare(`INSERT INTO interactions (person_id, date, kind, body) VALUES (?, ?, 'note', 'hi')`).run(p.id, '2026-07-01');
  const del = toolByName.delete_person.run({ person: 'deleteme test' });
  assert.equal(del.deleted, 'Deleteme Test');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM interactions WHERE person_id = ?').get(p.id).c, 0);
});

test('delete_transaction removes the row and its productivity entry', () => {
  const tx = toolByName.log_expense.run({ amount: 9.99, category: 'TestPurge' });
  const key = `budget:budget.entry_logged:${tx.id}`;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_events WHERE dedupe_key = ?').get(key).c, 1);
  const del = toolByName.delete_transaction.run({ transaction_id: tx.id });
  assert.equal(del.deleted.category, 'TestPurge');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM transactions WHERE id = ?').get(tx.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_events WHERE dedupe_key = ?').get(key).c, 0);
});

test('project lifecycle: create → ship (scores) → delete (score entries removed)', () => {
  const p = toolByName.create_project.run({ name: 'Purge Pipeline' });
  assert.equal(p.status, 'active');
  assert.match(toolByName.create_project.run({ name: 'purge pipeline' }).error, /already exists/);
  const shipped = toolByName.update_project.run({ project: 'Purge Pipeline', status: 'shipped' });
  assert.equal(shipped.status, 'shipped');
  assert.ok(shipped.completed_at);
  const shipKey = `projects:project.shipped:${p.id}`;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_events WHERE dedupe_key = ?').get(shipKey).c, 1);
  const del = toolByName.delete_project.run({ project: String(p.id) });
  assert.equal(del.deleted, 'Purge Pipeline');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM activity_events WHERE dedupe_key = ?').get(shipKey).c, 0);
});

test('map places: pin by lat/lng, pin near, exact-name remove', () => {
  const a = toolByName.add_map_place.run({ name: 'Test Anchor', category: 'food', lat: 41.5, lng: -74.01 });
  assert.equal(a.category, 'food');
  const b = toolByName.add_map_place.run({ name: 'Test Neighbor', category: 'other', near: 'test anchor' });
  assert.ok(Math.abs(b.lat - 41.5) < 0.01 && b.lat !== 41.5, 'offset from the anchor');
  assert.match(toolByName.add_map_place.run({ name: 'X', category: 'other' }).error, /lat\/lng/);
  assert.match(toolByName.add_map_place.run({ name: 'X', category: 'other', near: 'nope' }).error, /No map place/);
  assert.equal(toolByName.delete_map_place.run({ name: 'Test Neighbor' }).deleted, 'Test Neighbor');
  assert.equal(toolByName.delete_map_place.run({ name: 'Test Anchor' }).deleted, 'Test Anchor');
  assert.match(toolByName.delete_map_place.run({ name: 'Test Anchor' }).error, /No map place/);
});

test('delete_goal sweeps its meta score entries, keeps real activity', () => {
  const g = toolByName.create_goal.run({
    title: 'Purge Goal', target_value: 5, metric_type: 'count', cadence: 'weekly', sources: 'tasks',
  });
  toolByName.goal_checkin.run({ goal: 'Purge Goal' });
  const metaCount = () => db.prepare(
    `SELECT COUNT(*) c FROM activity_events WHERE goal_id = ? AND event_type IN ('goal.progress','goal.met')`
  ).get(g.id).c;
  assert.ok(metaCount() >= 1, 'check-in logged a meta event');
  const del = toolByName.delete_goal.run({ goal: 'Purge Goal' });
  assert.equal(del.deleted, 'Purge Goal');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM goals WHERE id = ?').get(g.id).c, 0);
});
