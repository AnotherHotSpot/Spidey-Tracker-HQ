// Protocols: the "(De)Activate <name> Protocol" matcher, the Deadman deletion
// core (target resolution, path confinement, purge, self-destruct script, and a
// scratch-dir fire), the safe-protocol toggles, and the Content-Protocol data
// mask. HQ_OS_CONFIG points config.js at a temp file so the real os.toml and,
// crucially, the real data/ folder are never involved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-protocols-test-'));
const cfgPath = path.join(dir, 'os.toml');
writeFileSync(cfgPath, [
  '[protocols.deadman]',
  'enabled = true',
  'scope = "data"',
  'confirm_window_ms = 5000',
  '[protocols.study]',
  'minutes = 25',
  'focus_minutes = 10',
  'break_minutes = 2',
  'long_break_minutes = 6',
  'cycles = 2',
  '',
].join('\n'));
process.env.HQ_OS_CONFIG = cfgPath;

let P; // protocols.js
let M; // content-mask.js
before(async () => {
  P = await import('../os/protocols.js');
  M = await import('../os/content-mask.js');
});
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* win locks */ } });

// ---- the phrase matcher -----------------------------------------------------

test('matchProtocolCommand recognizes activate/deactivate for every protocol', () => {
  assert.deepEqual(P.matchProtocolCommand('Activate Deadman Protocol'), { action: 'activate', protocol: 'deadman' });
  assert.deepEqual(P.matchProtocolCommand('activate content protocol'), { action: 'activate', protocol: 'content' });
  assert.deepEqual(P.matchProtocolCommand('engage all ears'), { action: 'activate', protocol: 'all_ears' });
  assert.deepEqual(P.matchProtocolCommand('turn on study mode'), { action: 'activate', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('Activate Build Protocol'), { action: 'activate', protocol: 'build' });
  assert.deepEqual(P.matchProtocolCommand('deactivate build mode'), { action: 'deactivate', protocol: 'build' });
  assert.deepEqual(P.matchProtocolCommand('Deactivate Content Protocol.'), { action: 'deactivate', protocol: 'content' });
  assert.deepEqual(P.matchProtocolCommand('stand down all ears protocol'), { action: 'deactivate', protocol: 'all_ears' });
  assert.deepEqual(P.matchProtocolCommand('stop study mode'), { action: 'deactivate', protocol: 'study' });
});

test('matchProtocolCommand accepts enter/exit phrasing (the way protocols are actually spoken)', () => {
  assert.deepEqual(P.matchProtocolCommand('enter build protocol'), { action: 'activate', protocol: 'build' });
  assert.deepEqual(P.matchProtocolCommand('Enter Study Mode'), { action: 'activate', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('exit build mode'), { action: 'deactivate', protocol: 'build' });
  assert.deepEqual(P.matchProtocolCommand('leave study mode'), { action: 'deactivate', protocol: 'study' });
});

test('matchProtocolCommand ignores questions and ordinary speech (no accidental fire)', () => {
  assert.equal(P.matchProtocolCommand('should I activate the deadman protocol?'), null);
  assert.equal(P.matchProtocolCommand('what is on my plate today'), null);
  assert.equal(P.matchProtocolCommand('activate'), null);            // no protocol named
  assert.equal(P.matchProtocolCommand('tell me about the content'), null); // no command verb at start
  assert.equal(P.matchProtocolCommand('start studying for my exam'), null); // "studying" != "study"
});

test('isDeadmanConfirm accepts only the deliberate passphrase', () => {
  assert.equal(P.isDeadmanConfirm('Confirm Deadman'), true);
  assert.equal(P.isDeadmanConfirm('confirm dead man protocol'), true);
  assert.equal(P.isDeadmanConfirm('yes'), false);
  assert.equal(P.isDeadmanConfirm('yes confirm deadman'), false); // must be the whole utterance
  assert.equal(P.isDeadmanConfirm('do it'), false);
});

// ---- Deadman deletion core --------------------------------------------------

test('resolveDeadmanTargets: data scope hits data/config/env; all scope hits the root', () => {
  const root = path.join(dir, 'hqroot');
  const dataTargets = P.resolveDeadmanTargets(root, 'data');
  assert.deepEqual(dataTargets, [
    path.resolve(root, 'data'),
    path.resolve(root, 'config', 'os.toml'),
    path.resolve(root, '.env'),
  ]);
  assert.deepEqual(P.resolveDeadmanTargets(root, 'all'), [path.resolve(root)]);
});

test('assertConfined allows inside-root paths and refuses escapes / rootish roots', () => {
  const root = path.join(dir, 'hqroot');
  assert.doesNotThrow(() => P.assertConfined(path.join(root, 'data'), root));
  assert.doesNotThrow(() => P.assertConfined(root, root));
  assert.throws(() => P.assertConfined(path.join(dir, 'elsewhere'), root), /outside the HQ folder/);
  const driveRoot = path.parse(process.cwd()).root;
  assert.throws(() => P.assertConfined(path.join(driveRoot, 'anything'), driveRoot), /drive\/home root/);
});

test('purgeTargets deletes targets, tolerates missing, and leaves siblings alone', () => {
  const root = path.join(dir, 'purge-root');
  mkdirSync(path.join(root, 'data', 'backups'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'hq.db'), 'DB');
  writeFileSync(path.join(root, 'data', 'backups', 'b1.db'), 'BK');
  writeFileSync(path.join(root, 'keep.txt'), 'KEEP');
  const removed = P.purgeTargets([
    path.join(root, 'data'),
    path.join(root, '.env'), // missing — tolerated
  ], { root });
  assert.ok(!existsSync(path.join(root, 'data')), 'data/ removed with its backups');
  assert.ok(existsSync(path.join(root, 'keep.txt')), 'siblings untouched');
  assert.equal(removed.length, 1);
});

test('purgeTargets refuses a target outside the root (defense in depth)', () => {
  const root = path.join(dir, 'confined-root');
  mkdirSync(root, { recursive: true });
  const outside = path.join(dir, 'outside.txt');
  writeFileSync(outside, 'SAFE');
  assert.throws(() => P.purgeTargets([outside], { root }), /outside the HQ folder/);
  assert.ok(existsSync(outside), 'the outside file was never touched');
});

test('buildPurgeScript (win) waits for the pid, guards on package.json, rmdirs, self-deletes', () => {
  const s = P.buildPurgeScript({ root: 'C:/app/hq', pid: 4242, platform: 'win32' });
  assert.equal(s.ext, 'cmd');
  assert.match(s.body, /PID eq 4242/);
  assert.match(s.body, /if not exist "C:\\app\\hq\\package\.json" exit \/b 1/);
  assert.match(s.body, /rmdir \/s \/q "C:\\app\\hq"/);
  assert.match(s.body, /del "%~f0"/);
});

test('buildPurgeScript (posix) waits for the pid, guards, rm -rf, self-deletes', () => {
  const s = P.buildPurgeScript({ root: '/app/hq', pid: 99, platform: 'linux' });
  assert.equal(s.ext, 'sh');
  assert.match(s.body, /kill -0 99/);
  assert.match(s.body, /\[ -f "\/app\/hq\/package\.json" \]/);
  assert.match(s.body, /rm -rf "\/app\/hq"/);
});

test('fireDeadman (data scope) closes the DB and deletes a scratch tree in-process, without exiting', async () => {
  const root = path.join(dir, 'fire-root');
  mkdirSync(path.join(root, 'data'), { recursive: true });
  mkdirSync(path.join(root, 'config'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'hq.db'), 'DB');
  writeFileSync(path.join(root, 'config', 'os.toml'), 'CFG');
  writeFileSync(path.join(root, '.env'), 'SECRET');
  writeFileSync(path.join(root, 'package.json'), '{}'); // app code — survives data scope

  let exited = false, closed = false;
  P._resetDeadmanForTest();
  const res = await P.fireDeadman({
    root, scope: 'data',
    exit: () => { exited = true; },
    dbmod: { db: { close() { closed = true; } } },
  });

  assert.equal(res.ok, true);
  assert.ok(closed, 'DB was closed to release the WAL handle');
  assert.ok(exited, 'exit was requested');
  assert.ok(!existsSync(path.join(root, 'data')), 'data/ erased');
  assert.ok(!existsSync(path.join(root, '.env')), '.env erased');
  assert.ok(!existsSync(path.join(root, 'config', 'os.toml')), 'config erased');
  assert.ok(existsSync(path.join(root, 'package.json')), 'app code survives a data-scope wipe');
});

test('fireDeadman (all scope) hands off to a detached script instead of deleting in-process', async () => {
  const root = path.join(dir, 'all-root');
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{}');
  const spawned = [];
  let exited = false;
  P._resetDeadmanForTest();
  const res = await P.fireDeadman({
    root, scope: 'all',
    exit: () => { exited = true; },
    fs: { writeFileSync, mkdtempSync },
    os: { tmpdir },
    child_process: { spawn: (...a) => { spawned.push(a); return { unref() {} }; } },
  });
  assert.equal(res.ok, true);
  assert.equal(res.scope, 'all');
  assert.equal(spawned.length, 1, 'a detached purge process was spawned');
  assert.ok(exited, 'the server exits so handles release for the script');
  assert.ok(existsSync(path.join(root, 'package.json')), 'in-process deletion did NOT run for all scope');
});

// ---- safe protocol toggles --------------------------------------------------

test('setProtocol toggles the three safe protocols and refuses Deadman', () => {
  let v = P.setProtocol('content', true).view;
  assert.equal(v.content.active, true);
  assert.equal(P.contentActive(), true);
  P.setProtocol('content', false);
  assert.equal(P.contentActive(), false);

  P.setProtocol('all_ears', true);
  assert.equal(P.allEarsActive(), true);
  P.setProtocol('all_ears', false);

  const s = P.setProtocol('study', true);
  assert.equal(s.view.study.active, true);
  assert.equal(s.view.study.phase, 'focus', 'a session starts in a focus round');
  assert.equal(s.view.study.cycle, 1);
  assert.equal(s.view.study.cycles, 2, 'reads cycles from config');
  assert.equal(s.view.study.minutes, 10, 'reads focus_minutes from config');
  assert.equal(s.view.study.focus_minutes, 10, 'plan exposed for the milestone track');
  assert.equal(s.view.study.break_minutes, 2);
  assert.equal(s.view.study.long_break_minutes, 6);
  assert.ok(s.view.study.remaining_ms > 0);
  // The start line is terse: it states the block, not how Pomodoro works.
  assert.match(s.spoken, /10-minute focus block/, 'the engage line names the starting block');
  assert.doesNotMatch(s.spoken, /break/i, 'no rundown of breaks / cycles in the start line');
  P.setProtocol('study', false);
  assert.equal(P.studyStatus().active, false);

  assert.throws(() => P.setProtocol('deadman', true), /voice-only/);
});

test('setStudyPaused freezes the countdown; resume re-arms it from the frozen point', async () => {
  P.setProtocol('study', true);

  const paused = P.setStudyPaused(true);
  assert.equal(paused.view.study.paused, true);
  assert.match(paused.spoken, /paused/i);
  const frozen = P.studyStatus().remaining_ms;
  assert.ok(frozen > 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(P.studyStatus().remaining_ms, frozen, 'the clock does not move while paused');

  // Pausing again is a polite no-op, not an error.
  assert.match(P.setStudyPaused(true).spoken, /already paused/i);

  const resumed = P.setStudyPaused(false);
  assert.equal(resumed.view.study.paused, false);
  assert.match(resumed.spoken, /minutes left/i);
  const after = P.studyStatus().remaining_ms;
  assert.ok(after > 0 && Math.abs(after - frozen) < 1000, 'resume continues from the frozen remaining');
  assert.equal(P.studyStatus().phase, 'focus', 'pause/resume never moves the phase');

  P.setProtocol('study', false);
  assert.throws(() => P.setStudyPaused(true), /not active/, 'no session to pause');
});

test('skipStudyPhase walks the whole set early and ends it after the long break', () => {
  P.setProtocol('study', true); // cycles=2, focus=10, break=2, long=6 from config
  assert.equal(P.studyStatus().phase, 'focus');

  let v = P.skipStudyPhase().view.study;
  assert.equal(v.phase, 'break', 'skipping focus starts the break now');
  assert.equal(v.cycle, 1);
  assert.equal(v.minutes, 2);

  v = P.skipStudyPhase().view.study;
  assert.equal(v.phase, 'focus', 'skipping the break starts the next round');
  assert.equal(v.cycle, 2);

  v = P.skipStudyPhase().view.study;
  assert.equal(v.phase, 'long_break', 'final round skips into the long break');
  assert.equal(v.minutes, 6);

  v = P.skipStudyPhase().view.study;
  assert.equal(v.active, false, 'skipping the long break completes the session');
  assert.throws(() => P.skipStudyPhase(), /not active/);
});

test('phase-transition announcements are terse — no preamble, rationale, or Pomodoro explainer', () => {
  const said = [];
  P.registerSpeaker({ say: (t) => said.push(t), sayEnd: () => {} });
  try {
    P.setProtocol('study', true); // cycles=2, focus=10, break=2, long=6
    P.skipStudyPhase(); // focus → break
    P.skipStudyPhase(); // break → focus (round 2)
    P.skipStudyPhase(); // focus → long break
    P.skipStudyPhase(); // long break → session ends
  } finally {
    P.registerSpeaker(null);
  }
  assert.deepEqual(said, [
    'Break time, 2 minutes.',
    'Back to work, 10-minute block.',
    'Long break, 6 minutes.',
    'Session complete, sir.',
  ]);
  // None of the lines explain what the protocol is or how Pomodoro works.
  for (const line of said) {
    assert.doesNotMatch(line, /pomodoro|round|cycle|earned|well done|call you back/i, `terse line: ${line}`);
  }
});

test('skipping while paused lands in the next phase RUNNING', async () => {
  P.setProtocol('study', true);
  P.setStudyPaused(true);
  const v = P.skipStudyPhase().view.study;
  assert.equal(v.phase, 'break');
  assert.equal(v.paused, false, 'the new phase is not paused');
  const r1 = P.studyStatus().remaining_ms;
  await new Promise((res) => setTimeout(res, 30));
  assert.ok(P.studyStatus().remaining_ms < r1, 'its clock is ticking');
  P.setProtocol('study', false);
});

test('matchProtocolCommand recognizes skip phrasing, with phase words implying study', () => {
  assert.deepEqual(P.matchProtocolCommand('skip study mode'), { action: 'skip', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('skip the break'), { action: 'skip', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('Skip this focus round'), { action: 'skip', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('skip ahead'), { action: 'skip', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('fast forward the break'), { action: 'skip', protocol: 'study' });
  // No phase word and no protocol name → not a protocol command.
  assert.equal(P.matchProtocolCommand('skip my 9am class'), null);
  // Verb must open the utterance.
  assert.equal(P.matchProtocolCommand('should I skip the break'), null);
});

test('matchProtocolCommand recognizes pause/resume phrasing for Study Mode', () => {
  assert.deepEqual(P.matchProtocolCommand('pause study mode'), { action: 'pause', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('Pause the study protocol'), { action: 'pause', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('hold study mode'), { action: 'pause', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('resume study mode'), { action: 'resume', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('continue the study protocol'), { action: 'resume', protocol: 'study' });
  assert.deepEqual(P.matchProtocolCommand('unpause study mode'), { action: 'resume', protocol: 'study' });
  // Pause phrasing on other protocols still parses (the voice layer refuses it).
  assert.deepEqual(P.matchProtocolCommand('pause content protocol'), { action: 'pause', protocol: 'content' });
  // Not commands: the verb must open the utterance.
  assert.equal(P.matchProtocolCommand('should I pause study mode'), null);
  assert.equal(P.matchProtocolCommand('I never hit pause during study'), null);
});

test('nextStudyPhase walks the pomodoro cycle: focus → break → focus → long break → done', () => {
  const cfg = { focus: 25, brk: 5, longBrk: 15, cycles: 2 };
  // Round 1 focus ends → short break.
  assert.deepEqual(P.nextStudyPhase({ phase: 'focus', cycle: 1 }, cfg), { phase: 'break', cycle: 1, minutes: 5 });
  // Break ends → round 2 focus.
  assert.deepEqual(P.nextStudyPhase({ phase: 'break', cycle: 1 }, cfg), { phase: 'focus', cycle: 2, minutes: 25 });
  // Final round's focus ends → the long break.
  assert.deepEqual(P.nextStudyPhase({ phase: 'focus', cycle: 2 }, cfg), { phase: 'long_break', cycle: 2, minutes: 15 });
  // Long break ends → the set is complete.
  assert.deepEqual(P.nextStudyPhase({ phase: 'long_break', cycle: 2 }, cfg), { done: true });
});

test('setProtocol toggles Build Mode and buildActive tracks it', () => {
  assert.equal(P.buildActive(), false);
  const v = P.setProtocol('build', true).view;
  assert.equal(v.build.active, true);
  assert.equal(P.buildActive(), true);
  P.setProtocol('build', false);
  assert.equal(P.buildActive(), false);
  assert.equal(P.protocolsView().build.active, false);
});

test('deadmanAvailable reflects the config gate', () => {
  assert.equal(P.deadmanAvailable(), true); // enabled = true in the temp config
  const v = P.protocolsView();
  assert.equal(v.deadman.available, true);
  assert.equal(v.deadman.voice_only, true);
});

// ---- Content Protocol data mask ---------------------------------------------

test('keyKind routes PII fields and passes identifiers/structure through', () => {
  assert.equal(M.keyKind('email'), 'email');
  assert.equal(M.keyKind('professor_email'), 'email');
  assert.equal(M.keyKind('phone'), 'phone');
  assert.equal(M.keyKind('address'), 'place');
  assert.equal(M.keyKind('name'), 'name');
  assert.equal(M.keyKind('limit_amount'), 'amount');
  assert.equal(M.keyKind('notes'), 'text');
  assert.equal(M.keyKind('lat'), 'coordLat');
  assert.equal(M.keyKind('birthday'), 'dob');
  // structural / non-PII → untouched (enums must survive so the UI never breaks)
  assert.equal(M.keyKind('id'), null);
  assert.equal(M.keyKind('person_id'), null);
  assert.equal(M.keyKind('status'), null);
  assert.equal(M.keyKind('due_date'), null);
  assert.equal(M.keyKind('email_mode'), null, 'enum, not an email');
  assert.equal(M.keyKind('attendance_status'), null);
  assert.equal(M.keyKind('source_type'), null);
});

test('maskEmail survives a high-bit hash (signed-shift regression) and masks the value', () => {
  // "alvarez@example.edu" hashes with the top bit set; a signed >> made the pool
  // index negative and returned undefined. Must not throw, and must change.
  const out = M.maskValue('professor_email', 'alvarez@example.edu', 'hq');
  assert.match(out, /@example\.com$/);
  assert.notEqual(out, 'alvarez@example.edu');
});

test('maskJson leaves enum/count fields intact on a realistic class row', () => {
  const row = { id: 3, name: 'CS 361', professor_email: 'alvarez@example.edu',
    email_mode: 'review', grace_minutes: 120, attendance_status: 'present' };
  const m = M.maskJson(row, 'hq');
  assert.equal(m.email_mode, 'review');
  assert.equal(m.grace_minutes, 120);
  assert.equal(m.attendance_status, 'present');
  assert.notEqual(m.professor_email, 'alvarez@example.edu');
});

test('maskJson is deterministic, structure-preserving, and masks the real values', () => {
  const row = {
    id: 7, person_id: 3, name: 'Sarah Chen', email: 'sarah@example.com', phone: '888-555-0100',
    amount: 42.5, status: 'open', lat: 40.0, lng: -75.0, notes: 'private', due_date: '2026-07-20',
    birthday: '1999-03-14',
  };
  const a = M.maskJson(row, 'seed');
  const b = M.maskJson(row, 'seed');
  assert.deepEqual(a, b, 'same seed → same mask');

  // identifiers, enums, layout dates preserved
  assert.equal(a.id, 7);
  assert.equal(a.person_id, 3);
  assert.equal(a.status, 'open');
  assert.equal(a.due_date, '2026-07-20');

  // PII actually changed
  assert.notEqual(a.name, 'Sarah Chen');
  assert.notEqual(a.email, 'sarah@example.com');
  assert.notEqual(a.phone, '888-555-0100');
  assert.notEqual(a.amount, 42.5);
  assert.notEqual(a.lat, 40.0);
  assert.notEqual(a.birthday, '1999-03-14');
  assert.match(a.email, /@example\.com$/);
  assert.equal(a.birthday.slice(0, 4), '1999', 'DOB keeps the year (age), moves month/day');
  assert.ok(Math.abs(a.lat - 40.0) < 0.1, 'coordinate nudged only slightly');
});

test('maskJson recurses into arrays and nested objects; empty strings pass through', () => {
  const payload = { people: [{ id: 1, name: 'A B' }, { id: 2, name: 'C D' }], meta: { note: '' } };
  const masked = M.maskJson(payload, 's');
  assert.equal(masked.people.length, 2);
  assert.equal(masked.people[0].id, 1);
  assert.notEqual(masked.people[0].name, 'A B');
  assert.equal(masked.meta.note, '');
});

test('contentMaskMiddleware masks life-data JSON only when active and never the /os control plane', () => {
  let active = false;
  const mw = M.contentMaskMiddleware(() => active);
  const run = (reqPath, body) => {
    let sent;
    const res = { json: (b) => { sent = b; } };
    mw({ path: reqPath, method: 'GET' }, res, () => {});
    res.json(body);
    return sent;
  };
  assert.equal(run('/people', { name: 'Real Name' }).name, 'Real Name', 'inactive → untouched');
  active = true;
  assert.notEqual(run('/people', { name: 'Real Name' }).name, 'Real Name', 'active → masked');
  assert.equal(run('/os/health', { name: 'Real Name' }).name, 'Real Name', '/os control plane skipped');
});

test('contentMaskMiddleware REFUSES writes while masked (a masked form must never save over real data)', () => {
  let active = true;
  const mw = M.contentMaskMiddleware(() => active);
  const call = (method, reqPath) => {
    let status = 200, sent, nexted = false;
    const res = { status(s) { status = s; return this; }, json(b) { sent = b; } };
    mw({ path: reqPath, method }, res, () => { nexted = true; });
    return { status, sent, nexted };
  };
  const put = call('PUT', '/resume/1');
  assert.equal(put.status, 409, 'a write while masked is refused');
  assert.equal(put.nexted, false, 'it never reaches the route');
  assert.match(put.sent.error, /Content Protocol is active/);
  assert.equal(put.sent.content_protocol, true, 'flagged so the UI can explain it');

  assert.equal(call('POST', '/tasks').status, 409);
  assert.equal(call('DELETE', '/people/3').status, 409);
  assert.equal(call('GET', '/resume/1').nexted, true, 'reads still flow through');
  // The control plane stays writable — it is how Content gets turned back OFF.
  assert.equal(call('POST', '/os/protocols').nexted, true, '/os writes are never blocked');

  active = false;
  assert.equal(call('PUT', '/resume/1').nexted, true, 'writes resume once the protocol is off');
});

test('the mask covers résumé PII but not the version label or the styling', () => {
  // The v5 document shape: version metadata on the row, content under `data`.
  const doc = {
    id: 1, label: 'Master', is_master: true,
    data: {
      basics: { name: 'Jordan Rivera', headline: 'CS student', email: 'jordan@example.com', phone: '888-555-0100', location: 'Anytown, USA' },
      summary: { title: 'Summary', content: '<p>Analytical and results-driven.</p>' },
      sections: {
        experience: { title: 'Experience', hidden: false, items: [
          { id: 'e1', company: 'Acme Security', position: 'Security Intern', location: 'Anytown, USA',
            description: '<ul><li>Built the AI pentest harness</li></ul>' },
        ] },
        profiles: { title: 'Profiles', items: [{ id: 'p1', network: 'GitHub', username: 'jrivera' }] },
        certifications: { title: 'Certifications', items: [{ id: 'c1', title: 'Security+', issuer: 'CompTIA' }] },
      },
      metadata: {
        template: 'onyx',
        page: { format: 'a4', marginX: 14 },
        design: { colors: { primary: 'rgba(220, 38, 38, 1)', text: 'rgba(0, 0, 0, 1)', background: 'rgba(255, 255, 255, 1)' } },
        typography: { body: { fontFamily: 'IBM Plex Serif', fontSize: 10, lineHeight: 1.5 } },
        layout: { sidebarWidth: 35, pages: [{ main: ['experience'], sidebar: ['profiles'] }] },
      },
    },
  };
  const m = M.maskJson(doc, 'hq');

  assert.equal(m.label, 'Master', 'the version label is a UI label, not PII — it must survive');
  assert.equal(m.id, 1);
  assert.notEqual(m.data.basics.name, 'Jordan Rivera');
  assert.notEqual(m.data.basics.headline, 'CS student');
  assert.notEqual(m.data.sections.experience.items[0].company, 'Acme Security', 'employer is identifying');
  assert.notEqual(m.data.sections.experience.items[0].description, doc.data.sections.experience.items[0].description);
  assert.notEqual(m.data.summary.content, doc.data.summary.content);
  // A profile handle identifies harder than the employer the mask already hides.
  assert.notEqual(m.data.sections.profiles.items[0].username, 'jrivera');
  assert.notEqual(m.data.sections.certifications.items[0].issuer, 'CompTIA');

  // STYLING MUST SURVIVE. `metadata.design.colors.text` and `page.format` sit
  // under keys the mask could plausibly claim; masking them would replace a CSS
  // colour with a sentence and the sheet would render as garbage.
  assert.deepEqual(m.data.metadata.design.colors, doc.data.metadata.design.colors);
  assert.equal(m.data.metadata.page.format, 'a4');
  assert.equal(m.data.metadata.template, 'onyx');
  assert.equal(m.data.metadata.typography.body.fontFamily, 'IBM Plex Serif');
  assert.deepEqual(m.data.metadata.layout.pages[0].main, ['experience'], 'layout drives what renders — never mask it');

  // Structure intact: ids and array shapes are what keep the UI coherent.
  assert.equal(m.data.sections.experience.items[0].id, 'e1');
  assert.equal(m.data.sections.experience.items.length, 1);
});

// A 40-character sentence in a section heading reflows a fixed-size page box,
// so the masked view would misreport how many pages the résumé prints to.
test('short labels get short stand-ins so masked layouts keep their shape', () => {
  for (const short of ['Experience', 'Security+', 'React', 'Skills']) {
    const out = M.maskValue('title', short, 'hq');
    assert.notEqual(out, short, `${short} should still be masked`);
    assert.ok(out.length <= 12, `"${short}" → "${out}" is too long to sit in a heading`);
  }
  // Real prose still gets prose, so a masked note doesn't read as a stray word.
  const long = M.maskValue('notes', 'A long paragraph about what I actually did at work.', 'hq');
  assert.ok(long.length > 20, `expected a sentence, got "${long}"`);
});
