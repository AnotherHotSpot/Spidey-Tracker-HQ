// Phase 0 of the Reactive Resume port: the pure document layer.
//
// These modules have no DB and no network, so they're tested directly. The
// invariants here are the ones that bite hardest if they regress:
//   - parsing REPAIRS instead of rejecting (an unopenable résumé has no backup),
//   - defaults are never shared between documents,
//   - array elements are addressed by id so concurrent edits can't cross,
//   - rich text is sanitized before it can reach innerHTML in Electron,
//   - the legacy migration loses nothing.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  defaultResumeData, safeDoc, docWarnings, blankItem, sectionById,
  SECTION_KEYS, TEMPLATE_IDS, DEFAULT_TEMPLATE,
} from '../../lib/resume/schema.js';
import { applyOps, getPath, sectionPath, parsePath } from '../../lib/resume/paths.js';
import { sanitizeHtml, bulletsToHtml, htmlToBullets, htmlToText, textToHtml, isEmptyHtml } from '../../lib/resume/html.js';
import { rgba, readableOn, parseColor } from '../../lib/resume/color.js';
import { legacyToV5, matchSectionKey, applyLegacyStyle, profileFromLink } from '../lib/resume/migrate.js';

// ---- schema -----------------------------------------------------------------

test('a new document has every section, a valid template and a usable layout', () => {
  const d = defaultResumeData();
  for (const k of SECTION_KEYS) {
    assert.ok(d.sections[k], `missing section ${k}`);
    assert.deepEqual(d.sections[k].items, []);
    assert.ok(d.sections[k].title, `section ${k} has no default title`);
  }
  assert.equal(d.metadata.template, DEFAULT_TEMPLATE);
  assert.ok(TEMPLATE_IDS.includes(d.metadata.template));
  assert.equal(d.metadata.page.format, 'a4');
  assert.ok(d.metadata.layout.pages.length >= 1);
});

test('parsing repairs junk instead of throwing', () => {
  const d = safeDoc({
    sections: 'not an object',
    basics: { name: 42, email: null },
    summary: null,
    metadata: { page: 5, template: 'gengar', design: 'nope' },
  });
  assert.equal(d.basics.name, '');                    // wrong type → default
  assert.equal(d.metadata.template, DEFAULT_TEMPLATE); // unported template → default
  assert.equal(d.metadata.page.format, 'a4');          // object-level repair is fully populated,
  assert.equal(typeof d.metadata.page.marginX, 'number'); // not a bare {}
  assert.equal(d.summary.title, 'Summary');
  assert.ok(d.metadata.design.colors.primary.startsWith('rgba('));
});

test('safeDoc never throws, whatever it is handed', () => {
  for (const junk of [null, undefined, 0, 'string', [], true, { metadata: [] }]) {
    assert.doesNotThrow(() => safeDoc(junk), `threw on ${JSON.stringify(junk)}`);
    assert.ok(safeDoc(junk).sections.experience);
  }
});

// The bug this guards: `z.array(...).catch([])` returns the SAME array instance
// on every parse, so pushing an item into one document appeared in every other
// document parsed from a default. It shipped as "résumé #4 has résumé #3's jobs".
test('two documents never share a default array', () => {
  const a = defaultResumeData();
  const b = defaultResumeData();
  a.sections.experience.items.push(blankItem('experience'));
  a.customSections.push({ id: 'x', type: 'projects', title: 'T', icon: '', columns: 1, hidden: false, keepTogether: false, startOnNewPage: false, items: [] });
  a.metadata.layout.pages[0].main.push('bogus');
  assert.equal(b.sections.experience.items.length, 0, 'items array is shared');
  assert.equal(b.customSections.length, 0, 'customSections array is shared');
  assert.ok(!b.metadata.layout.pages[0].main.includes('bogus'), 'layout pages are shared');
});

test('duplicate item ids are re-minted so #id addressing stays unambiguous', () => {
  const d = safeDoc({ sections: { skills: { items: [{ id: 'x', name: 'a' }, { id: 'x', name: 'b' }] } } });
  const [i, j] = d.sections.skills.items;
  assert.notEqual(i.id, j.id);
  assert.equal(i.name, 'a');
  assert.equal(j.name, 'b');
});

test('blankItem produces the right shape per section type', () => {
  assert.deepEqual(Object.keys(blankItem('languages')).sort(), ['fluency', 'hidden', 'id', 'language', 'level'].sort());
  assert.equal(blankItem('experience').roles.length, 0);
  assert.equal(blankItem('skills').level, 0);
});

test('sectionById finds built-ins, the summary and custom sections', () => {
  const d = safeDoc({ customSections: [{ id: 'c1', type: 'awards', title: 'Hackathons' }] });
  assert.equal(sectionById(d, 'skills'), d.sections.skills);
  assert.equal(sectionById(d, 'summary'), d.summary);
  assert.equal(sectionById(d, 'c1').title, 'Hackathons');
  assert.equal(sectionById(d, 'nope'), null);
});

// Upstream's silent-disappearance bug: metadata.layout decides what renders, so
// a populated section missing from every page is invisible with no error.
test('docWarnings reports sections that would silently not render', () => {
  const d = defaultResumeData();
  d.sections.awards.items.push(blankItem('awards'));
  d.metadata.layout.pages = [{ fullWidth: false, main: ['experience'], sidebar: ['ghost-section'] }];
  const w = docWarnings(d);
  assert.ok(w.unplaced.includes('awards'), 'populated but unplaced section not reported');
  assert.ok(!w.unplaced.includes('skills'), 'empty sections should not be reported');
  assert.deepEqual(w.dangling, ['ghost-section']);
});

// ---- paths / ops ------------------------------------------------------------

test('paths address array items by id, and by index only where position is identity', () => {
  assert.deepEqual(parsePath('sections.experience.items.#e1.company').map((s) => s.kind),
    ['key', 'key', 'key', 'id', 'key']);
  const d = safeDoc({ sections: { experience: { items: [{ id: 'a', company: 'Acme' }] } } });
  assert.equal(getPath(d, 'sections.experience.items.#a.company'), 'Acme');
  assert.equal(getPath(d, 'metadata.layout.pages.0.main').length > 0, true);
  assert.equal(getPath(d, 'sections.experience.items.#missing.company'), undefined);
});

test('the five ops behave', () => {
  let d = safeDoc({ sections: { experience: { items: [{ id: 'a', company: 'A' }, { id: 'b', company: 'B' }, { id: 'c', company: 'C' }] } } });
  const names = () => d.sections.experience.items.map((i) => i.company).join(',');

  d = applyOps(d, [{ op: 'set', path: 'basics.name', value: 'Jordan' }]);
  assert.equal(d.basics.name, 'Jordan');

  d = applyOps(d, [{ op: 'set', path: 'sections.experience.items.#b.position', value: 'Engineer' }]);
  assert.equal(getPath(d, 'sections.experience.items.#b.position'), 'Engineer');

  d = applyOps(d, [{ op: 'swap', path: 'sections.experience.items.#a', with: 'sections.experience.items.#c' }]);
  assert.equal(names(), 'C,B,A');

  d = applyOps(d, [{ op: 'move', path: 'sections.experience.items.#B'.toLowerCase(), index: 0 }]);
  assert.equal(names(), 'B,C,A');

  d = applyOps(d, [{ op: 'insert', path: 'sections.experience.items', value: { ...blankItem('experience'), id: 'z', company: 'Z' } }]);
  assert.equal(names(), 'B,C,A,Z');

  d = applyOps(d, [{ op: 'insert', path: 'sections.experience.items', index: 0, value: { ...blankItem('experience'), id: 'y', company: 'Y' } }]);
  assert.equal(names(), 'Y,B,C,A,Z');

  d = applyOps(d, [{ op: 'remove', path: 'sections.experience.items.#c' }]);
  assert.equal(names(), 'Y,B,A,Z');
});

// The reason ops exist at all: a failed batch must leave the caller's document
// untouched, so the route can persist only on success with nothing to unwind.
test('a bad op rejects the whole batch and never mutates the input', () => {
  const d = safeDoc({ sections: { experience: { items: [{ id: 'a', company: 'A' }] } } });
  const before = JSON.stringify(d);
  const bad = [
    [{ op: 'set', path: 'sections.experience.items.#nope.company', value: 'x' }],
    [{ op: 'set', path: 'basics.name', value: 'ok' }, { op: 'frobnicate', path: 'basics.name' }],
    [{ op: 'move', path: 'basics.name', index: 0 }],
    [],
  ];
  for (const ops of bad) assert.throws(() => applyOps(d, ops), `should have rejected ${JSON.stringify(ops)}`);
  assert.equal(JSON.stringify(d), before, 'input document was mutated by a failed batch');
});

test('sectionPath distinguishes built-in, summary and custom sections', () => {
  const d = safeDoc({ customSections: [{ id: 'c1', type: 'awards' }] });
  assert.equal(sectionPath('skills', d), 'sections.skills');
  assert.equal(sectionPath('summary', d), 'summary');
  assert.equal(sectionPath('c1', d), 'customSections.#c1');
});

// ---- html sanitizer ---------------------------------------------------------

test('sanitizeHtml keeps résumé formatting and drops everything else', () => {
  assert.equal(sanitizeHtml('<ul><li>a</li><li>b</li></ul>'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(sanitizeHtml('<p><strong>x</strong> and <em>y</em></p>'), '<p><strong>x</strong> and <em>y</em></p>');
  assert.equal(sanitizeHtml('<div><p>unwrap me</p></div>'), '<p>unwrap me</p>');   // unknown tag unwrapped, text kept
  assert.equal(sanitizeHtml('<p onclick="evil()">x</p>'), '<p>x</p>');             // attributes stripped
  assert.equal(sanitizeHtml('</p>stray'), 'stray');
  assert.equal(sanitizeHtml('<p><em>unclosed</p>'), '<p><em>unclosed</em></p>');
});

test('sanitizeHtml neutralises script execution vectors', () => {
  for (const attack of [
    '<script>alert(1)</script>',
    'text <script>bad',                              // unclosed
    '<scr<script>x</script>ipt>alert(1)</script>',   // nested reconstruction
    '<img src=x onerror=alert(1)>',
    '<iframe src="evil"></iframe>',
    '<svg onload=alert(1)>',
  ]) {
    const out = sanitizeHtml(attack);
    assert.ok(!/<script|onerror|onload|<iframe|<svg|<img/i.test(out), `leaked through: ${attack} -> ${out}`);
  }
});

test('sanitizeHtml only allows navigable protocols on links', () => {
  assert.match(sanitizeHtml('<a href="https://x.com">ok</a>'), /^<a href="https:\/\/x\.com"/);
  // An unsafe href downgrades to <span>; the </a> must still close that span or
  // it swallows every following sibling.
  assert.equal(sanitizeHtml('<a href="javascript:evil()">a</a><b>b</b>'), '<span>a</span><b>b</b>');
  assert.ok(!sanitizeHtml('<a href="data:text/html,x">a</a>').includes('<a '));
});

test('bullet and text conversions round-trip', () => {
  assert.equal(bulletsToHtml(['one', 'two']), '<ul><li>one</li><li>two</li></ul>');
  assert.deepEqual(htmlToBullets('<ul><li>one</li><li>two</li></ul>'), ['one', 'two']);
  assert.deepEqual(htmlToBullets(''), []);
  assert.equal(bulletsToHtml([]), '');
  assert.equal(bulletsToHtml(['', '  ']), '', 'blank bullets should not produce an empty list');
  assert.equal(htmlToText('<p>a</p><p>b</p>'), 'a\nb');
  assert.match(textToHtml('para one\n\npara two'), /^<p>para one<\/p><p>para two<\/p>$/);
  assert.equal(bulletsToHtml(['a & <b>']), '<ul><li>a &amp; &lt;b&gt;</li></ul>', 'bullet text must be escaped');
  assert.ok(isEmptyHtml('<p></p>') && isEmptyHtml('') && !isEmptyHtml('<p>x</p>'));
});

test('rich text is sanitized as the document is parsed, not at the call site', () => {
  const d = safeDoc({ sections: { experience: { items: [{ id: 'e', description: '<p onclick="x">hi<script>alert(1)</script></p>' }] } } });
  assert.equal(d.sections.experience.items[0].description, '<p>hi</p>');
  assert.equal(safeDoc({ summary: { content: '<img src=x onerror=y>' } }).summary.content, '');
});

// ---- colour -----------------------------------------------------------------

test('colours parse from hex and rgba, and alpha can be overridden', () => {
  assert.deepEqual(parseColor('#dc2626'), { r: 220, g: 38, b: 38, a: 1 });
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.equal(rgba('#dc2626'), 'rgba(220, 38, 38, 1)');
  // The v5 schema stores rgba strings, which upstream's hexToRgb cannot read —
  // this is the case that breaks the ported tinted templates if it regresses.
  assert.equal(rgba('rgba(220, 38, 38, 1)', 0.2), 'rgba(220, 38, 38, 0.2)');
  assert.equal(rgba('not a colour'), 'rgba(0, 0, 0, 1)');
  assert.equal(readableOn('#ffffff'), 'rgba(0, 0, 0, 1)');
  assert.equal(readableOn('#111111'), 'rgba(255, 255, 255, 1)');
});

// ---- legacy migration -------------------------------------------------------

test('section headings route to the right typed section', () => {
  assert.equal(matchSectionKey('Professional Experience'), 'experience');
  assert.equal(matchSectionKey('Work History'), 'experience');
  // Regression: /professional/ used to be an alternative on the experience
  // pattern, so this heading was claimed as Experience — and the real
  // Experience section was then demoted to a custom section.
  assert.equal(matchSectionKey('Professional Certifications'), 'certifications');
  assert.equal(matchSectionKey('Technical Projects'), 'projects', 'projects must win over the skills /technical/ alternative');
  assert.equal(matchSectionKey('Core Competencies'), 'skills');
  assert.equal(matchSectionKey('Technical Proficiencies'), 'skills');
  assert.equal(matchSectionKey('Summary'), 'summary');
  assert.equal(matchSectionKey('Assorted Nonsense'), null);
});

test('the legacy migration loses no entries and preserves section order', () => {
  const legacy = {
    full_name: 'Jordan', headline: 'Security', email: 'a@b.c', phone: '555', location: 'NY',
    links: [{ label: 'LinkedIn', url: 'https://www.linkedin.com/in/handle/' }],
    style: {},
    sections: [
      { title: 'Summary', kind: 'text', body: 'Two lines\n\nof prose', entries: [] },
      { title: 'Professional Experience', kind: 'entries', entries: [
        { title: 'Engineer', organization: 'Acme', location: 'NY', start_date: '2024', end_date: null, current: true, bullets: ['Did a thing', 'Did another'] },
      ] },
      { title: 'Professional Certifications', kind: 'entries', entries: [{ title: 'Security+', organization: 'CompTIA', bullets: [] }] },
      { title: 'Assorted Nonsense', kind: 'entries', entries: [{ title: 'Thing', organization: 'Org', bullets: ['b'] }] },
    ],
  };
  const d = legacyToV5(legacy);

  assert.equal(d.basics.name, 'Jordan');
  assert.equal(d.basics.email, 'a@b.c');
  assert.match(d.summary.content, /Two lines/);

  const job = d.sections.experience.items[0];
  assert.equal(job.company, 'Acme');
  assert.equal(job.position, 'Engineer');
  assert.equal(job.period, '2024 – Present', 'current should render as Present');
  assert.equal(job.description, '<ul><li>Did a thing</li><li>Did another</li></ul>');

  assert.equal(d.sections.certifications.items[0].title, 'Security+');
  assert.equal(d.sections.certifications.items[0].issuer, 'CompTIA');
  assert.equal(d.sections.profiles.items[0].username, 'handle');

  // Unrecognised headings survive as custom sections rather than being dropped.
  const custom = d.customSections.find((c) => c.title === 'Assorted Nonsense');
  assert.ok(custom, 'unrecognised section was dropped');
  assert.equal(custom.items.length, 1);

  // Everything the user had must be placed on a page, or it renders as nothing.
  assert.deepEqual(docWarnings(d).unplaced, []);
  const main = d.metadata.layout.pages[0].main;
  assert.deepEqual(main.slice(0, 3), ['summary', 'experience', 'certifications'], 'original order not preserved');
  assert.ok(main.includes(custom.id));
});

test('a duplicate heading becomes a custom section instead of overwriting', () => {
  const d = legacyToV5({
    links: [], style: {},
    sections: [
      { title: 'Skills', kind: 'entries', entries: [{ title: 'First', bullets: ['a'] }] },
      { title: 'Technical Skills', kind: 'entries', entries: [{ title: 'Second', bullets: ['b'] }] },
    ],
  });
  assert.equal(d.sections.skills.items[0].name, 'First');
  assert.equal(d.customSections[0].type, 'skills', 'the duplicate should keep its best-guess type');
  assert.equal(d.customSections[0].items[0].name, 'Second');
});

test('a prose section that is not the summary survives as rich text', () => {
  const d = legacyToV5({ links: [], style: {}, sections: [{ title: 'Notes', kind: 'text', body: 'freeform', entries: [] }] });
  assert.equal(d.customSections[0].type, 'summary');
  assert.match(d.customSections[0].items[0].content, /freeform/);
});

test('legacy style maps onto v5 metadata', () => {
  const d = applyLegacyStyle(defaultResumeData(), { template: 'minimal', accent: '#2563a8', font: 'georgia', size: 'l', density: 'compact' });
  assert.equal(d.metadata.template, 'bronzor');
  assert.equal(d.metadata.design.colors.primary, 'rgba(37, 99, 168, 1)');
  assert.equal(d.metadata.typography.body.fontFamily, 'Merriweather');
  assert.equal(d.metadata.typography.body.fontSize, 11.5);
  assert.equal(d.metadata.typography.body.lineHeight, 1.3);
  // An unported legacy template must not leave metadata.template invalid.
  assert.ok(TEMPLATE_IDS.includes(applyLegacyStyle(defaultResumeData(), { template: 'whatever' }).metadata.template));
});

test('profileFromLink derives a handle and an icon without echoing the label', () => {
  const p = profileFromLink({ label: 'LinkedIn', url: 'https://www.linkedin.com/in/jordan-rivera/' });
  assert.equal(p.network, 'LinkedIn');
  assert.equal(p.username, 'jordan-rivera');
  assert.equal(p.icon, 'linkedin-logo');
  // "LinkedIn / LinkedIn" is what the naive mapping produced; it reads as a bug.
  assert.notEqual(profileFromLink({ label: 'GitHub', url: 'https://github.com/github' }).username, 'GitHub');
  assert.equal(profileFromLink({ label: 'Site', url: 'not a url' }).username, '');
});
