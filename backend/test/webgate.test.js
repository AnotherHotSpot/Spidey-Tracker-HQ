// WS2 web-access gate: pure decision logic for WebSearch/WebFetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideWebUse, urlHost } from '../os/agent/webgate.js';

const web = (over = {}) => ({
  enabled: true, max_uses_per_turn: 3, allow_domains: [], block_domains: [], ...over,
});

test('disabled config denies everything', () => {
  const v = decideWebUse({ name: 'WebSearch', input: { query: 'x' }, web: web({ enabled: false }), used: 0 });
  assert.equal(v.allow, false);
  assert.match(v.reason, /disabled/i);
});

test('per-turn cap counts searches and fetches together', () => {
  assert.equal(decideWebUse({ name: 'WebSearch', input: {}, web: web(), used: 2 }).allow, true);
  const capped = decideWebUse({ name: 'WebFetch', input: { url: 'https://a.com' }, web: web(), used: 3 });
  assert.equal(capped.allow, false);
  assert.match(capped.reason, /cap/i);
});

test('block list wins, including subdomains', () => {
  const w = web({ block_domains: ['bad.com'] });
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://bad.com/x' }, web: w, used: 0 }).allow, false);
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://sub.bad.com/x' }, web: w, used: 0 }).allow, false);
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://notbad.com/x' }, web: w, used: 0 }).allow, true);
});

test('non-empty allow list restricts fetches to it (subdomains ok)', () => {
  const w = web({ allow_domains: ['wikipedia.org'] });
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://en.wikipedia.org/wiki/X' }, web: w, used: 0 }).allow, true);
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://evil.org/' }, web: w, used: 0 }).allow, false);
  // allow list does not restrict WebSearch (no URL to check)
  assert.equal(decideWebUse({ name: 'WebSearch', input: { query: 'x' }, web: w, used: 0 }).allow, true);
});

test('block beats allow when both match', () => {
  const w = web({ allow_domains: ['site.com'], block_domains: ['private.site.com'] });
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://private.site.com/x' }, web: w, used: 0 }).allow, false);
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'https://site.com/x' }, web: w, used: 0 }).allow, true);
});

test('malformed fetch URLs are refused, host parsing is sane', () => {
  assert.equal(decideWebUse({ name: 'WebFetch', input: {}, web: web(), used: 0 }).allow, false);
  assert.equal(decideWebUse({ name: 'WebFetch', input: { url: 'not a url' }, web: web(), used: 0 }).allow, false);
  assert.equal(urlHost('https://A.Example.COM/p'), 'a.example.com');
  assert.equal(urlHost('garbage'), null);
});
