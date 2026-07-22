// The HQ API surface, as an ordered, replayable script of HTTP requests.
//
// Why this exists: backend/routes/ had no test coverage at all. This catalogue
// is both that first coverage AND the parity gate for the Next.js migration —
// the same script is replayed against the Express stack and the Next stack and
// the two responses must match exactly (see api-parity.test.js).
//
// Shape: an ordered list of steps. `path`/`body` may be functions of `ctx`, a
// bag that earlier steps populate via `save` (so a POST's new id can feed the
// PATCH/DELETE that follow). Order matters — steps are not independent.
//
// `expect` is the status the CURRENT Express stack returns. It is asserted so
// this file fails loudly if a route changes behaviour, rather than silently
// re-baselining. It is NOT how parity is judged: parity compares the two
// stacks' actual responses to each other.

/** Steps whose side effects are destructive, external, or need models/LLM. */
export const EXCLUDED = {
  'POST /api/data/import': 'wipes and replaces every table — run only in its own isolated test',
  'POST /api/data/backup': 'writes real backup files outside the scratch DB',
  'POST /api/os/agent/chat': 'calls Claude through llm/client.js — no LLM in tests',
  'POST /api/os/agent/confirm': 'requires a live kernel session from agent/chat',
  'POST /api/os/tts': 'needs the sherpa-onnx voice models loaded',
  'POST /api/os/vault/reindex': 'walks and embeds the real Obsidian vault',
  'POST /api/os/vault/brief/write': 'writes into the real vault HQ/ folder',
  'POST /api/os/brain/distill': 'nightly distillation — calls Claude',
};

const j = (body) => ({ body });

export const STEPS = [
  // ---- health & settings ---------------------------------------------
  { name: 'health', method: 'GET', path: '/api/health' },
  { name: 'settings.get', method: 'GET', path: '/api/settings' },
  { name: 'settings.patch', method: 'PATCH', path: '/api/settings', ...j({ user_name: 'Parity' }) },
  { name: 'settings.after', method: 'GET', path: '/api/settings' },

  // ---- today / calendar / review / suggestions ------------------------
  { name: 'today', method: 'GET', path: '/api/today' },
  { name: 'calendar.missing-params', method: 'GET', path: '/api/calendar', expect: 400 },
  {
    name: 'calendar.range',
    method: 'GET',
    path: () => {
      const d = new Date();
      const start = new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
      const end = new Date(d.getFullYear(), d.getMonth() + 2, 0).toISOString().slice(0, 10);
      return `/api/calendar?start=${start}&end=${end}`;
    },
  },
  { name: 'review', method: 'GET', path: '/api/review' },
  { name: 'suggestions', method: 'GET', path: '/api/suggestions' },
  { name: 'search.empty', method: 'GET', path: '/api/search' },
  { name: 'search.hit', method: 'GET', path: '/api/search?q=CS' },

  // ---- classes lifecycle ----------------------------------------------
  { name: 'classes.list', method: 'GET', path: '/api/classes' },
  { name: 'classes.404', method: 'GET', path: '/api/classes/999999', expect: 404 },
  { name: 'classes.create.invalid', method: 'POST', path: '/api/classes', ...j({}), expect: 400 },
  {
    name: 'classes.create',
    method: 'POST',
    path: '/api/classes',
    ...j({
      name: 'PARITY 101',
      location: 'Room 1',
      days: 'Mon,Wed',
      start_time: '09:00',
      end_time: '09:50',
      term_start: '2026-01-05',
      term_end: '2026-03-20',
      professor_name: 'Dr. Parity',
      professor_email: 'parity@example.edu',
    }),
    expect: 201,
    save: (b, ctx) => (ctx.classId = b.id),
  },
  { name: 'classes.get', method: 'GET', path: (ctx) => `/api/classes/${ctx.classId}` },
  {
    name: 'classes.patch',
    method: 'PATCH',
    path: (ctx) => `/api/classes/${ctx.classId}`,
    ...j({ location: 'Room 2' }),
  },
  { name: 'classes.patch.404', method: 'PATCH', path: '/api/classes/999999', ...j({ location: 'x' }), expect: 404 },

  // ---- events lifecycle ------------------------------------------------
  { name: 'events.list', method: 'GET', path: '/api/events' },
  { name: 'events.404', method: 'GET', path: '/api/events/999999', expect: 404 },
  { name: 'events.create.invalid', method: 'POST', path: '/api/events', ...j({ title: 'no datetime' }), expect: 400 },
  {
    name: 'events.create',
    method: 'POST',
    path: '/api/events',
    ...j({ title: 'Parity appointment', datetime_start: '2026-08-01 14:00', location: 'Clinic' }),
    expect: 201,
    save: (b, ctx) => (ctx.eventId = b.id),
  },
  { name: 'events.get', method: 'GET', path: (ctx) => `/api/events/${ctx.eventId}` },
  {
    name: 'events.patch',
    method: 'PATCH',
    path: (ctx) => `/api/events/${ctx.eventId}`,
    ...j({ location: 'Clinic B' }),
  },

  // ---- tasks lifecycle (incl. repeat spawn) ----------------------------
  { name: 'tasks.list', method: 'GET', path: '/api/tasks' },
  { name: 'tasks.list.filtered', method: 'GET', path: '/api/tasks?status=open' },
  { name: 'tasks.create.invalid', method: 'POST', path: '/api/tasks', ...j({}), expect: 400 },
  {
    name: 'tasks.create',
    method: 'POST',
    path: '/api/tasks',
    ...j({ title: 'Parity task', priority: 'high', due_date: '2026-08-02' }),
    expect: 201,
    save: (b, ctx) => (ctx.taskId = b.id),
  },
  { name: 'tasks.patch', method: 'PATCH', path: (ctx) => `/api/tasks/${ctx.taskId}`, ...j({ notes: 'noted' }) },
  { name: 'tasks.patch.404', method: 'PATCH', path: '/api/tasks/999999', ...j({ notes: 'x' }), expect: 404 },
  { name: 'tasks.toggle.done', method: 'POST', path: (ctx) => `/api/tasks/${ctx.taskId}/toggle`, ...j({}) },
  { name: 'tasks.toggle.reopen', method: 'POST', path: (ctx) => `/api/tasks/${ctx.taskId}/toggle`, ...j({}) },
  { name: 'tasks.toggle.404', method: 'POST', path: '/api/tasks/999999/toggle', ...j({}), expect: 404 },

  // ---- habits -----------------------------------------------------------
  { name: 'habits.list', method: 'GET', path: '/api/habits' },
  { name: 'habits.history', method: 'GET', path: '/api/habits/history' },
  {
    name: 'habits.create',
    method: 'POST',
    path: '/api/habits',
    ...j({ name: 'Parity habit' }),
    save: (b, ctx) => (ctx.habitId = b.id),
  },
  { name: 'habits.toggle.on', method: 'POST', path: (ctx) => `/api/habits/${ctx.habitId}/toggle`, ...j({}) },
  { name: 'habits.toggle.off', method: 'POST', path: (ctx) => `/api/habits/${ctx.habitId}/toggle`, ...j({}) },

  // ---- budget -----------------------------------------------------------
  { name: 'budget.transactions', method: 'GET', path: '/api/budget/transactions' },
  // The UI always sends ?month= (Budget.jsx:19-21), so this is the real surface.
  { name: 'budget.budgets', method: 'GET', path: '/api/budget/budgets?month=2026-08' },
  { name: 'budget.summary', method: 'GET', path: '/api/budget/summary?month=2026-08' },
  // PRE-EXISTING BUG (not introduced by the migration): both routes bind
  // req.query.month straight into SQLite, and node:sqlite throws on undefined,
  // so omitting the param 500s instead of defaulting via monthStr() or 400ing.
  // Pinned here so the Next port reproduces it exactly — parity first, then fix
  // it on both stacks in one deliberate change.
  { name: 'budget.budgets.no-month', method: 'GET', path: '/api/budget/budgets', expect: 500 },
  { name: 'budget.summary.no-month', method: 'GET', path: '/api/budget/summary', expect: 500 },
  { name: 'budget.tx.invalid', method: 'POST', path: '/api/budget/transactions', ...j({ note: 'no date' }), expect: 400 },
  {
    name: 'budget.tx.create',
    method: 'POST',
    path: '/api/budget/transactions',
    ...j({ date: '2026-08-01', amount: -12.5, category: 'Food', note: 'Parity lunch' }),
    save: (b, ctx) => (ctx.txId = b.id),
  },
  {
    name: 'budget.budget.invalid',
    method: 'POST',
    path: '/api/budget/budgets',
    ...j({ category: 'Food' }),
    expect: 400,
  },
  {
    name: 'budget.budget.create',
    method: 'POST',
    path: '/api/budget/budgets',
    ...j({ category: 'Food', month: '2026-08', limit_amount: 300 }),
    save: (b, ctx) => (ctx.budgetId = b.id),
  },
  { name: 'budget.summary.after', method: 'GET', path: '/api/budget/summary?month=2026-08' },

  // ---- people / groups ---------------------------------------------------
  { name: 'people.list', method: 'GET', path: '/api/people' },
  { name: 'people.graph', method: 'GET', path: '/api/people/graph' },
  { name: 'people.interactions', method: 'GET', path: '/api/people/interactions' },
  {
    name: 'people.create',
    method: 'POST',
    path: '/api/people',
    ...j({ name: 'Parity Person', relationship: 'friend', email: 'pp@example.com' }),
    save: (b, ctx) => (ctx.personId = b.id),
  },
  { name: 'people.get', method: 'GET', path: (ctx) => `/api/people/${ctx.personId}` },
  { name: 'people.patch', method: 'PATCH', path: (ctx) => `/api/people/${ctx.personId}`, ...j({ notes: 'met at parity' }) },
  {
    name: 'people.person2',
    method: 'POST',
    path: '/api/people',
    ...j({ name: 'Parity Two', relationship: 'colleague' }),
    save: (b, ctx) => (ctx.person2Id = b.id),
  },
  {
    name: 'people.connect.self',
    method: 'POST',
    path: (ctx) => `/api/people/${ctx.personId}/connections`,
    body: (ctx) => ({ other_id: ctx.personId }), // self-connection is rejected
    expect: 400,
  },
  {
    name: 'people.connect.unknown',
    method: 'POST',
    path: (ctx) => `/api/people/${ctx.personId}/connections`,
    ...j({ other_id: 999999 }),
    expect: 400,
  },
  {
    name: 'people.connect',
    method: 'POST',
    path: (ctx) => `/api/people/${ctx.personId}/connections`,
    body: (ctx) => ({ other_id: ctx.person2Id, relationship: 'knows', note: 'parity' }),
    expect: 201,
  },
  {
    name: 'people.interaction.invalid',
    method: 'POST',
    path: (ctx) => `/api/people/${ctx.personId}/interactions`,
    ...j({ kind: 'call' }), // `body` is required
    expect: 400,
  },
  {
    name: 'people.interaction',
    method: 'POST',
    path: (ctx) => `/api/people/${ctx.personId}/interactions`,
    ...j({ date: '2026-08-01', kind: 'call', body: 'parity call' }),
    expect: 201,
    save: (b, ctx) => (ctx.interactionId = b?.id),
  },
  { name: 'groups.list', method: 'GET', path: '/api/groups' },
  {
    name: 'groups.create',
    method: 'POST',
    path: '/api/groups',
    ...j({ name: 'Parity Group' }),
    save: (b, ctx) => (ctx.groupId = b.id),
  },
  { name: 'groups.get', method: 'GET', path: (ctx) => `/api/groups/${ctx.groupId}` },
  {
    name: 'groups.addMember',
    method: 'POST',
    path: (ctx) => `/api/groups/${ctx.groupId}/members`,
    body: (ctx) => ({ person_id: ctx.personId }),
  },
  { name: 'groups.patch', method: 'PATCH', path: (ctx) => `/api/groups/${ctx.groupId}`, ...j({ name: 'Parity Group 2' }) },

  // ---- map ---------------------------------------------------------------
  { name: 'map.list', method: 'GET', path: '/api/map' },
  {
    name: 'map.create',
    method: 'POST',
    path: '/api/map',
    ...j({ label: 'Parity Place', lat: 44.56, lng: -123.28, kind: 'place' }),
    save: (b, ctx) => (ctx.mapId = b?.id),
  },

  // ---- attendance ---------------------------------------------------------
  { name: 'attendance.pending', method: 'GET', path: '/api/attendance/pending' },
  { name: 'attendance.invalid-status', method: 'POST', path: '/api/attendance/1', ...j({ status: 'bogus' }), expect: 400 },
  { name: 'attendance.404', method: 'POST', path: '/api/attendance/999999', ...j({ status: 'attended' }), expect: 404 },

  // ---- email ---------------------------------------------------------------
  { name: 'email.templates', method: 'GET', path: '/api/email/templates' },
  { name: 'email.queue', method: 'GET', path: '/api/email/queue' },
  { name: 'email.log', method: 'GET', path: '/api/email/log' },
  { name: 'email.template.invalid', method: 'POST', path: '/api/email/templates', ...j({ name: 'x' }), expect: 400 },
  {
    name: 'email.template.create',
    method: 'POST',
    path: '/api/email/templates',
    ...j({ name: 'Parity tmpl', subject: 'Absent', body: 'I was absent.' }),
    save: (b, ctx) => (ctx.templateId = b.id),
  },
  {
    name: 'email.template.patch',
    method: 'PATCH',
    path: (ctx) => `/api/email/templates/${ctx.templateId}`,
    ...j({ subject: 'Absent (revised)' }),
  },
  { name: 'email.template.404', method: 'PATCH', path: '/api/email/templates/999999', ...j({ subject: 'x' }), expect: 404 },

  // ---- notifications --------------------------------------------------------
  { name: 'notifications.list', method: 'GET', path: '/api/notifications' },
  { name: 'notifications.read', method: 'POST', path: '/api/notifications/read', ...j({}) },

  // ---- productivity ----------------------------------------------------------
  { name: 'prod.summary', method: 'GET', path: '/api/productivity/summary' },
  { name: 'prod.trends', method: 'GET', path: '/api/productivity/trends' },
  { name: 'prod.breakdown', method: 'GET', path: '/api/productivity/breakdown' },
  { name: 'prod.events', method: 'GET', path: '/api/productivity/events' },
  { name: 'prod.goals', method: 'GET', path: '/api/productivity/goals' },
  { name: 'prod.projects', method: 'GET', path: '/api/productivity/projects' },
  { name: 'prod.recompute', method: 'POST', path: '/api/productivity/recompute', ...j({}) },
  {
    name: 'prod.goal.create',
    method: 'POST',
    path: '/api/productivity/goals',
    ...j({ title: 'Parity goal', target: 10, period: 'week' }),
    save: (b, ctx) => (ctx.goalId = b?.id),
  },
  { name: 'prod.goal.detail', method: 'GET', path: (ctx) => `/api/productivity/goals/${ctx.goalId}` },
  {
    name: 'prod.goal.progress',
    method: 'POST',
    path: (ctx) => `/api/productivity/goals/${ctx.goalId}/progress`,
    ...j({ amount: 2, mode: 'add' }),
  },
  {
    name: 'prod.goal.progress.undo',
    method: 'DELETE',
    path: (ctx) => `/api/productivity/goals/${ctx.goalId}/progress?event=999999`,
    expect: 404,
  },
  {
    name: 'prod.project.create',
    method: 'POST',
    path: '/api/productivity/projects',
    ...j({ name: 'Parity project' }),
    save: (b, ctx) => (ctx.projectId = b?.id),
  },

  // ---- quickadd ----------------------------------------------------------------
  { name: 'quickadd.task', method: 'POST', path: '/api/quickadd', ...j({ text: 'parity chore tomorrow 3pm' }) },
  { name: 'quickadd.expense', method: 'POST', path: '/api/quickadd', ...j({ text: 'spent 14 on lunch' }) },
  { name: 'quickadd.empty', method: 'POST', path: '/api/quickadd', ...j({ text: '' }), expect: 400 },

  // ---- resume ---------------------------------------------------------------------
  // Note: the resume routes return the WHOLE résumé (getFullResume) from section
  // and entry creates, not the created row — so ids are read back off the tree.
  { name: 'resume.list', method: 'GET', path: '/api/resume' },
  { name: 'resume.create.invalid', method: 'POST', path: '/api/resume', ...j({}), expect: 400 },
  {
    name: 'resume.create',
    method: 'POST',
    path: '/api/resume',
    ...j({ label: 'Parity Resume' }),
    expect: 201,
    save: (b, ctx) => (ctx.resumeId = b?.id),
  },
  { name: 'resume.get', method: 'GET', path: (ctx) => `/api/resume/${ctx.resumeId}` },
  { name: 'resume.404', method: 'GET', path: '/api/resume/999999', expect: 404 },
  { name: 'resume.section.invalid', method: 'POST', path: (ctx) => `/api/resume/${ctx.resumeId}/sections`, ...j({}), expect: 400 },
  { name: 'resume.section.404', method: 'POST', path: '/api/resume/999999/sections', ...j({ title: 'X' }), expect: 404 },
  {
    name: 'resume.section',
    method: 'POST',
    path: (ctx) => `/api/resume/${ctx.resumeId}/sections`,
    ...j({ title: 'Parity Experience', kind: 'entries' }),
    expect: 201,
    save: (b, ctx) => (ctx.sectionId = b?.sections?.at(-1)?.id),
  },
  {
    name: 'resume.entry',
    method: 'POST',
    path: (ctx) => `/api/resume/sections/${ctx.sectionId}/entries`,
    ...j({ title: 'Engineer', organization: 'Parity Corp', bullets: ['Shipped parity'] }),
    expect: 201,
  },
  { name: 'resume.entry.404', method: 'POST', path: '/api/resume/sections/999999/entries', ...j({ title: 'x' }), expect: 400 },
  { name: 'resume.duplicate', method: 'POST', path: (ctx) => `/api/resume/${ctx.resumeId}/duplicate`, ...j({}), expect: 201 },

  // ---- music ---------------------------------------------------------------------
  { name: 'music.config', method: 'GET', path: '/api/music/config' },
  { name: 'music.token', method: 'GET', path: '/api/music/token' },

  // ---- data exports (headers matter as much as the body) --------------------------
  { name: 'data.export.ics', method: 'GET', path: '/api/data/export.ics' },
  { name: 'data.export.json', method: 'GET', path: '/api/data/export' },
  { name: 'data.backups', method: 'GET', path: '/api/data/backups' },
  { name: 'data.import.invalid', method: 'POST', path: '/api/data/import', ...j({ nope: true }), expect: 400 },

  // ---- HQ/OS control plane ----------------------------------------------------------
  { name: 'os.health', method: 'GET', path: '/api/os/health' },
  { name: 'os.config', method: 'GET', path: '/api/os/config' },
  { name: 'os.protocols', method: 'GET', path: '/api/os/protocols' },
  { name: 'os.usage', method: 'GET', path: '/api/os/usage/summary' },
  { name: 'os.vault.status', method: 'GET', path: '/api/os/vault/status' },
  { name: 'os.vault.search', method: 'GET', path: '/api/os/vault/search?q=hq' },
  { name: 'os.brain', method: 'GET', path: '/api/os/brain' },
  { name: 'os.brain.review', method: 'GET', path: '/api/os/brain/review' },
  { name: 'os.events', method: 'GET', path: '/api/os/events' },
  { name: 'os.events.sources', method: 'GET', path: '/api/os/events/sources' },
  // Exercised for status/coverage, but NOT byte-compared across stacks: the
  // brief's body is prose written by Claude, so two calls legitimately differ
  // ("Today is back-loaded and tight in the middle…" vs "Today's real
  // constraint is the 13:00–14:00 stack…"). Nothing about that is a migration
  // signal. Note it also spends subscription tokens on every gate run.
  { name: 'os.brief.today', method: 'GET', path: '/api/os/brief/today', gateExempt: 'LLM-generated prose — nondeterministic by construction' },
  { name: 'os.session.unknown', method: 'GET', path: '/api/os/agent/session/nope', expect: 404 },

  // ---- content protocol: the mask must change life data but not /api/os ---------------
  { name: 'protocol.invalid', method: 'POST', path: '/api/os/protocols', ...j({ protocol: 'content' }), expect: 400 },
  // Deadman is voice-only by design — the API path must stay shut (THREAT_MODEL).
  { name: 'protocol.deadman.refused', method: 'POST', path: '/api/os/protocols', ...j({ protocol: 'deadman', active: true }), expect: 403 },
  { name: 'protocol.content.on', method: 'POST', path: '/api/os/protocols', ...j({ protocol: 'content', active: true }) },
  { name: 'masked.people', method: 'GET', path: '/api/people' },
  { name: 'masked.today', method: 'GET', path: '/api/today' },
  { name: 'masked.os.health', method: 'GET', path: '/api/os/health' },
  // While masked, WRITES ARE REFUSED (409) — not paranoia: an edit form filled
  // from a masked GET would otherwise save the fake values over the real data.
  // (content-mask.js:177-190.) Read-only is the only coherent meaning of "the
  // screen is showing fake data".
  { name: 'masked.write.refused', method: 'POST', path: '/api/tasks', ...j({ title: 'should not save' }), expect: 409 },
  { name: 'masked.patch.refused', method: 'PATCH', path: '/api/settings', ...j({ user_name: 'nope' }), expect: 409 },
  { name: 'masked.delete.refused', method: 'DELETE', path: '/api/tasks/1', expect: 409 },
  // ...but the /api/os control plane still accepts writes, or the protocol
  // could never be turned back OFF.
  { name: 'protocol.content.off', method: 'POST', path: '/api/os/protocols', ...j({ protocol: 'content', active: false }) },
  { name: 'unmasked.people', method: 'GET', path: '/api/people' },

  // ---- deletes last, so the reads above had data to work with ---------------------------
  { name: 'resume.delete', method: 'DELETE', path: (ctx) => `/api/resume/${ctx.resumeId}` },
  { name: 'map.delete', method: 'DELETE', path: (ctx) => `/api/map/${ctx.mapId}` },
  { name: 'groups.delete', method: 'DELETE', path: (ctx) => `/api/groups/${ctx.groupId}` },
  { name: 'people.delete2', method: 'DELETE', path: (ctx) => `/api/people/${ctx.person2Id}` },
  { name: 'people.delete', method: 'DELETE', path: (ctx) => `/api/people/${ctx.personId}` },
  { name: 'email.template.delete', method: 'DELETE', path: (ctx) => `/api/email/templates/${ctx.templateId}` },
  { name: 'budget.budget.delete', method: 'DELETE', path: (ctx) => `/api/budget/budgets/${ctx.budgetId}` },
  { name: 'budget.tx.delete', method: 'DELETE', path: (ctx) => `/api/budget/transactions/${ctx.txId}` },
  { name: 'habits.delete', method: 'DELETE', path: (ctx) => `/api/habits/${ctx.habitId}` },
  { name: 'tasks.delete', method: 'DELETE', path: (ctx) => `/api/tasks/${ctx.taskId}` },
  { name: 'events.delete', method: 'DELETE', path: (ctx) => `/api/events/${ctx.eventId}` },
  { name: 'classes.delete', method: 'DELETE', path: (ctx) => `/api/classes/${ctx.classId}` },
];

const resolve = (v, ctx) => (typeof v === 'function' ? v(ctx) : v);

/**
 * The steps to replay. PARITY_ONLY=tasks,habits narrows the gate to the routers
 * converted so far, so each one can be proven at parity the moment it lands
 * instead of waiting for all 24. Setup steps (creates whose ids later steps
 * need) always run, or the filtered steps would have nothing to point at.
 */
export function selectedSteps(only = process.env.PARITY_ONLY) {
  if (!only) return STEPS;
  const groups = only.split(',').map((s) => s.trim()).filter(Boolean);
  const wanted = (s) => groups.some((g) => s.name === g || s.name.startsWith(g + '.'));
  return STEPS.filter((s) => wanted(s) || Boolean(s.save));
}

/** Replay every step against `origin`. Returns [{ name, method, path, status, headers, body }]. */
export async function replay(origin, { onStep, steps = selectedSteps() } = {}) {
  const ctx = {};
  const out = [];
  for (const step of steps) {
    const path = resolve(step.path, ctx);
    const body = resolve(step.body, ctx);
    const res = await fetch(origin + path, {
      method: step.method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    if (step.save && res.ok) step.save(parsed, ctx);
    const record = {
      name: step.name,
      method: step.method,
      path,
      status: res.status,
      headers: {
        'content-type': res.headers.get('content-type'),
        'content-disposition': res.headers.get('content-disposition'),
      },
      body: parsed,
    };
    out.push(record);
    onStep?.(record, step);
  }
  return out;
}
