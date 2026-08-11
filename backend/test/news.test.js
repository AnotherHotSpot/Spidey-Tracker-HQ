// News pure logic: RSS parsing and the cross-feed merge (dedupe + caps).
// The network path is deliberately untested — feeds are external.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRss, mergeItems, briefItems } from '../lib/news.js';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Feed</title>
  <item>
    <title><![CDATA[Summit ends with a deal &amp; a handshake]]></title>
    <link>https://example.com/a</link>
    <description><![CDATA[<p>Leaders <b>agreed</b> on terms.</p>]]></description>
    <pubDate>Thu, 16 Jul 2026 09:00:00 GMT</pubDate>
  </item>
  <item>
    <title>Markets steady after rate decision</title>
    <link>https://example.com/b</link>
    <pubDate>Thu, 16 Jul 2026 11:30:00 GMT</pubDate>
  </item>
  <item>
    <title>No link, should be dropped</title>
    <description>orphan</description>
  </item>
</channel></rss>`;

test('parseRss extracts title/link/summary, unescapes CDATA, strips HTML', () => {
  const items = parseRss(RSS, 'BBC');
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Summit ends with a deal & a handshake');
  assert.equal(items[0].link, 'https://example.com/a');
  assert.equal(items[0].summary, 'Leaders agreed on terms.');
  assert.equal(items[0].source, 'BBC');
  assert.ok(items[0].published_at.startsWith('2026-07-16'));
  assert.equal(items[1].summary, '');
});

test('parseRss tolerates garbage', () => {
  assert.deepEqual(parseRss('<html>not a feed</html>', 'X'), []);
  assert.deepEqual(parseRss('', 'X'), []);
});

test('mergeItems dedupes near-identical titles and sorts newest first', () => {
  const mk = (title, source, ts) => ({ title, source, link: `https://x/${ts}`, summary: '', published_at: null, ts });
  const merged = mergeItems([
    [mk('Big storm hits the coast', 'BBC', 100)],
    [mk('Big storm hits the coast!', 'NPR', 200), mk('Elections called early', 'NPR', 50)],
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].ts, 200); // newest kept, duplicate (ts 100) dropped
  assert.equal(merged[1].title, 'Elections called early');
});

// briefItems is what the agent's world_news tool hands the model: short, capped,
// and filterable — a rundown, never the whole feed.
const NOW = Date.parse('2026-07-16T12:00:00Z');
const brief = (over = {}) => ({
  source: 'BBC', title: 'Storm hits the coast', summary: 'x'.repeat(400),
  link: 'https://x/1', published_at: null, ts: Date.parse('2026-07-16T09:00:00Z'), ...over,
});

test('briefItems clips the gist, keeps the source, and ages each item', () => {
  const [it] = briefItems([brief()], { now: NOW });
  assert.equal(it.title, 'Storm hits the coast');
  assert.equal(it.source, 'BBC');
  assert.equal(it.gist.length, 160); // full summary never reaches the model
  assert.equal(it.hours_ago, 3);
  assert.equal(it.link, undefined); // voice replies must not carry URLs
});

test('briefItems filters by topic across title and summary', () => {
  const items = [
    brief({ title: 'Markets rally', summary: 'stocks up' }),
    brief({ title: 'Storm warning', summary: 'coastal flooding in Miami' }),
  ];
  assert.equal(briefItems(items, { topic: 'markets', now: NOW }).length, 1);
  assert.equal(briefItems(items, { topic: 'MIAMI', now: NOW })[0].title, 'Storm warning');
  assert.equal(briefItems(items, { topic: 'nothing here', now: NOW }).length, 0);
  assert.equal(briefItems(items, { topic: '  ', now: NOW }).length, 2); // blank = no filter
});

test('briefItems caps the count (default 12, hard max 24)', () => {
  const many = Array.from({ length: 40 }, (_, i) => brief({ title: `Story ${i}` }));
  assert.equal(briefItems(many, { now: NOW }).length, 12);
  assert.equal(briefItems(many, { limit: 99, now: NOW }).length, 24);
  assert.equal(briefItems(many, { limit: 0, now: NOW }).length, 12); // bad input → default
  assert.equal(briefItems(many, { limit: 3, now: NOW }).length, 3);
});

test('mergeItems caps one source from flooding', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({
    title: `Story number ${i}`, source: 'BBC', link: `https://x/${i}`, summary: '', published_at: null, ts: i,
  }));
  const merged = mergeItems([many]);
  assert.ok(merged.length <= 8, `per-source cap held (${merged.length})`);
});
