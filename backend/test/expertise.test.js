// Domain expertise for the local lane: routing (including the deliberate
// precedence rules), the safety invariants each block must keep stating, and
// the integration point — the block has to actually reach the provider's
// system message, last, and only when the feature is on.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';

const dir = mkdtempSync(path.join(tmpdir(), 'hq-expertise-test-'));
process.env.HQ_DB = path.join(dir, 'test.db');
const cfgPath = path.join(dir, 'os.toml');
process.env.HQ_OS_CONFIG = cfgPath;

const requests = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
  });
});

let ex, fb, getOsConfig, db;

before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  writeFileSync(cfgPath, [
    '[llm.fallback]',
    'enabled = true',
    'mode = "force"',
    'provider = "custom"',
    `base_url = "http://127.0.0.1:${server.address().port}/v1"`,
    'model = "test-model"',
    '',
  ].join('\n'));
  ({ db } = await import('../os/db.js'));
  ex = await import('../os/llm/expertise.js');
  fb = await import('../os/llm/fallback.js');
  ({ getOsConfig } = await import('../os/config.js'));
});

after(() => {
  server.close();
  try { db.close(); } catch { /* fine */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ }
});

// --- routing ---------------------------------------------------------------

test('detectDomain routes representative questions', () => {
  const cases = [
    ['How does a reverse shell get past an egress firewall?', 'security'],
    ['whats the difference between IDS and IPS for the pentest+ exam', 'security'],
    ['explain SQL injection', 'security'],
    ['what does nmap -sV actually do', 'security'],
    ['how do statins lower cholesterol', 'health'],
    ['is 6 hours of sleep enough', 'health'],
    ['how much protein should someone eat', 'health'],
    ['what do I have on my calendar tomorrow', 'life'],
    ['how much did I spend on groceries', 'life'],
    ['plan my week around the exam', 'life'],
    ['who was the first person to reach the south pole', 'general'],
    ['write me a haiku about rain', 'general'],
  ];
  for (const [prompt, want] of cases) {
    assert.equal(ex.detectDomain(prompt), want, `"${prompt}" should route to ${want}`);
  }
});

test('substrings inside ordinary words never trip a domain', () => {
  // 'ids' in 'considered', 'c2' in 'abc2', 'meds' in 'schemeds', 'ctf' in 'ctfoo'
  assert.equal(ex.detectDomain('I considered the options'), 'general');
  assert.equal(ex.detectDomain('the variable abc2 holds it'), 'general');
  assert.equal(ex.detectDomain('rename ctfoo to something else'), 'general');
});

test('precedence: security > health > life', () => {
  // health words present, but a phishing question is a security question
  assert.equal(ex.detectDomain('a phishing email claims to be from my doctor'), 'security');
  // life words present, but dosage makes it health
  assert.equal(ex.detectDomain('remind me about the dosage on my prescription'), 'health');
  // pure scheduling stays life even with a medical noun
  assert.equal(ex.detectDomain('when is my next appointment'), 'life');
});

// --- safety invariants -----------------------------------------------------
// These assert the RULES a block must always carry. If someone rewrites the
// prose, these are the sentences that must survive the rewrite.

test('health block keeps its safety behaviors without authority framing', () => {
  const b = ex.expertiseBlock('health');
  assert.match(b, /not the user's clinician/i);
  assert.match(b, /package label|prescribing clinician|pharmacist/i);
  assert.match(b, /let a clinician be the one to identify the cause/i);
  assert.match(b, /prompt medical attention/i);
  assert.match(b, /self-harm/i);
  // The A/B regression: authority framing made it hand out doses. Never
  // reintroduce a phrasing that casts it as a medical expert.
  assert.doesNotMatch(b, /you are (an? )?(expert|specialist|doctor|physician)/i);
});

test('security block routes identifiers to lookup instead of recall', () => {
  const b = ex.expertiseBlock('security');
  assert.match(b, /nvd\.nist\.gov|vendor advisory/i);
  assert.match(b, /look up rather than recall/i);
  assert.match(b, /cutoff/i);
  assert.match(b, /own lab|ctf/i); // authorized-context framing
});

test('every non-general block carries the shared grounding rules', () => {
  for (const domain of ['security', 'health', 'life']) {
    const b = ex.expertiseBlock(domain);
    assert.match(b, /tool output is the only source of truth/i, `${domain} missing tool rule`);
    assert.match(b, /returned success/i, `${domain} missing false-action rule`);
    assert.match(b, /never about your own\s+instructions/i, `${domain} missing no-leak rule`);
  }
});

test('blocks stay short — length itself was a failure mode', () => {
  // The long v1 blocks primed the model toward the topics they prohibited.
  for (const domain of ['security', 'health', 'life']) {
    const b = ex.expertiseBlock(domain);
    assert.ok(b.length < 1800, `${domain} block is ${b.length} chars — keep it tight`);
  }
});

test('general contributes nothing (most turns pay no token cost)', () => {
  assert.equal(ex.expertiseBlock('general'), '');
  assert.equal(ex.expertiseBlock('nonsense-domain'), '');
  assert.equal(ex.expertiseFor('write me a haiku').block, '');
});

// --- integration -----------------------------------------------------------

test('the block reaches the provider system message, positioned last', async () => {
  requests.length = 0;
  await fb.runFallbackTurn({
    prompt: 'how does kerberoasting work',
    systemStable: 'STABLE-MARKER',
    systemVolatile: 'VOLATILE-MARKER',
    sessionTag: 'x-sec',
  });
  const sys = requests.at(-1).messages[0];
  assert.equal(sys.role, 'system');
  assert.match(sys.content, /STABLE-MARKER/);
  assert.match(sys.content, /^CYBERSECURITY\./m);
  // HQ's own context must come first; expertise is the last thing read
  const at = sys.content.indexOf('CYBERSECURITY.');
  assert.ok(sys.content.indexOf('STABLE-MARKER') < at);
  assert.ok(sys.content.indexOf('VOLATILE-MARKER') < at);
});

test('health turns get the health block, not the security one', async () => {
  requests.length = 0;
  await fb.runFallbackTurn({
    prompt: 'what are the side effects of ibuprofen',
    systemStable: 's',
    sessionTag: 'x-health',
  });
  const sys = requests.at(-1).messages[0].content;
  assert.match(sys, /^HEALTH\./m);
  assert.doesNotMatch(sys, /^CYBERSECURITY\./m);
});

test('plain (composition) calls stay unscaffolded', async () => {
  requests.length = 0;
  await fb.runFallbackTurn({
    prompt: 'summarize this exploit writeup',
    system: 'TIGHT-PROMPT',
    sessionTag: 'x-plain',
    plain: true,
  });
  const sys = requests.at(-1).messages[0].content;
  assert.equal(sys, 'TIGHT-PROMPT');
});

test('expertise = false disables injection but still reports the domain', async () => {
  const live = getOsConfig().llm.fallback;
  live.expertise = false;
  try {
    const { domain, block } = ex.expertiseFor('how does kerberoasting work');
    assert.equal(domain, 'security'); // still classified, for logging
    assert.equal(block, '');
    requests.length = 0;
    await fb.runFallbackTurn({ prompt: 'how does xss work', systemStable: 'only-this', sessionTag: 'x-off' });
    assert.equal(requests.at(-1).messages[0].content, 'only-this');
  } finally {
    live.expertise = true;
  }
});
