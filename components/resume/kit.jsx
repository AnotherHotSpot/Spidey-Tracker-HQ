'use client';

import { useDoc } from './DocContext';
import { F, FRich, FList, FLevel, Opt } from './fields';
import { blankItem, sectionById, uid } from '@/lib/resume/schema';
import { isEmptyHtml } from '@/lib/resume/html';

/*
 * The shared render kit.
 *
 * Upstream Reactive Resume has NO shared kit: each of its templates re-declares
 * Section, Rating, Link, LinkedEntity, Header and thirteen section wrappers
 * verbatim — ~550 lines apiece that differ only in Tailwind classes. Extracting
 * them once is what makes a ported template a thin file, and it's what lets
 * click-to-edit and the add/move/delete controls exist in every template
 * without being written twelve times.
 *
 * Templates supply LOOK (wrappers, heading treatment, rules, alignment) and the
 * kit supplies STRUCTURE.
 */

// ---- small pieces -----------------------------------------------------------

/** A Phosphor glyph. Bundled locally — see components/resume/fonts.js. */
export const Icon = ({ name, className = '' }) =>
  (name && name !== 'none' ? <i className={`ph ph-bold ph-${name} ${className}`} aria-hidden /> : null);

/** A hyperlink that never prints a raw URL.
 *
 * The label falls back to the host, never to `href`. The Content Protocol masks
 * by key name and `url` has no safe key-level rule (masking every `url` in HQ
 * would break the news feed), so a bare URL on the sheet would survive masking
 * and put the user's real GitHub handle on screen during a screen share. */
export function Link({ url, label, icon = 'link', className = '' }) {
  const href = (url || '').trim();
  if (!/^https?:\/\//i.test(href)) return null;
  let shown = label;
  if (!shown) {
    try { shown = new URL(href).hostname.replace(/^www\./, ''); } catch { shown = 'link'; }
  }
  return (
    <span className={`inline-flex items-center gap-[3pt] ${className}`}>
      <Icon name={icon} className="text-rr-primary" />
      <a href={href} target="_blank" rel="noreferrer noopener nofollow">{shown}</a>
    </span>
  );
}

/** Editable contact line under the name. */
export function ContactRow({ className = '', separator = null }) {
  const { doc } = useDoc();
  const bits = [
    { path: 'basics.location', ph: 'City, State', icon: 'map-pin' },
    { path: 'basics.phone', ph: 'phone', icon: 'phone' },
    { path: 'basics.email', ph: 'email', icon: 'at' },
  ];
  return (
    <div className={`flex flex-wrap items-center gap-x-[8pt] gap-y-[2pt] ${className}`}>
      {bits.map((b, i) => (
        <span key={b.path} className="rr-opt inline-flex items-center gap-[4pt]">
          {separator && i > 0 ? <span className="opacity-40">{separator}</span> : null}
          <Icon name={b.icon} className="text-rr-primary" />
          <F path={b.path} ph={b.ph} />
        </span>
      ))}
      <Opt as="span" className="inline-flex items-center gap-[4pt]">
        <Icon name="globe" className="text-rr-primary" />
        <F path="basics.website.label" ph="website label" />
      </Opt>
      {doc.basics.customFields.map((f) => (
        <span key={f.id} className="inline-flex items-center gap-[4pt]">
          <Icon name={f.icon || 'dot'} className="text-rr-primary" />
          <F path={`basics.customFields.#${f.id}.text`} ph="detail" />
        </span>
      ))}
    </div>
  );
}

/** The optional photo. Reads every knob v5 exposes; hidden by default. */
export function Picture({ className = '' }) {
  const { doc } = useDoc();
  const p = doc.picture;
  if (p.hidden || !p.url) return null;
  return (
    <img
      src={p.url}
      alt=""
      className={`object-cover ${className}`}
      style={{
        width: `${p.size}pt`,
        height: `${p.size / (p.aspectRatio || 1)}pt`,
        borderRadius: `${p.borderRadius}pt`,
        border: p.borderWidth ? `${p.borderWidth}pt solid ${p.borderColor}` : undefined,
        boxShadow: p.shadowWidth ? `0 0 ${p.shadowWidth}pt ${p.shadowColor}` : undefined,
        transform: p.rotation ? `rotate(${p.rotation}deg)` : undefined,
      }}
    />
  );
}

// ---- item bodies ------------------------------------------------------------
//
// One layout per section type, shared by every template. `base` is the document
// path of the item, so each field binds itself.

const Head = ({ left, right }) => (
  <div className="flex items-start justify-between gap-[8pt]">
    <div className="min-w-0 flex-1">{left}</div>
    {right ? <div className="shrink-0 text-right">{right}</div> : null}
  </div>
);

const Strong = ({ path, ph }) => <F path={path} ph={ph} className="font-semibold" />;
const Muted = ({ path, ph }) => <Opt><F path={path} ph={ph} className="opacity-75" /></Opt>;
const Desc = ({ base }) => <FRich path={`${base}.description`} ph="What you did, and what it changed." />;

const ITEM_BODIES = {
  experience: (base) => (
    <>
      <Head
        left={<><Strong path={`${base}.company`} ph="Company" /><Muted path={`${base}.position`} ph="Role" /></>}
        right={<><F path={`${base}.period`} ph="Jun 2025 – Present" /><Muted path={`${base}.location`} ph="Location" /></>}
      />
      <Desc base={base} />
    </>
  ),
  education: (base) => (
    <>
      <Head
        left={<>
          <Strong path={`${base}.school`} ph="School" />
          <div><F path={`${base}.degree`} ph="Degree" /><Opt as="span"> · <F path={`${base}.area`} ph="Field of study" /></Opt></div>
        </>}
        right={<><F path={`${base}.period`} ph="2023 – 2027" /><Muted path={`${base}.grade`} ph="GPA" /></>}
      />
      <Desc base={base} />
    </>
  ),
  projects: (base) => (
    <>
      <Head left={<Strong path={`${base}.name`} ph="Project" />} right={<F path={`${base}.period`} ph="2025" />} />
      <Desc base={base} />
    </>
  ),
  volunteer: (base) => (
    <>
      <Head
        left={<Strong path={`${base}.organization`} ph="Organization" />}
        right={<><F path={`${base}.period`} ph="2025" /><Muted path={`${base}.location`} ph="Location" /></>}
      />
      <Desc base={base} />
    </>
  ),
  awards: (base) => (
    <>
      <Head
        left={<><Strong path={`${base}.title`} ph="Award" /><Muted path={`${base}.awarder`} ph="Awarded by" /></>}
        right={<F path={`${base}.date`} ph="2025" />}
      />
      <Desc base={base} />
    </>
  ),
  certifications: (base) => (
    <>
      <Head
        left={<><Strong path={`${base}.title`} ph="Certification" /><Muted path={`${base}.issuer`} ph="Issuer" /></>}
        right={<F path={`${base}.date`} ph="2025" />}
      />
      <Desc base={base} />
    </>
  ),
  publications: (base) => (
    <>
      <Head
        left={<><Strong path={`${base}.title`} ph="Title" /><Muted path={`${base}.publisher`} ph="Publisher" /></>}
        right={<F path={`${base}.date`} ph="2025" />}
      />
      <Desc base={base} />
    </>
  ),
  references: (base) => (
    <>
      <Head
        left={<><Strong path={`${base}.name`} ph="Name" /><Muted path={`${base}.position`} ph="Their role" /></>}
        right={<Muted path={`${base}.phone`} ph="phone" />}
      />
      <Desc base={base} />
    </>
  ),
  skills: (base, { levelType }) => (
    <>
      <Head
        left={<><Strong path={`${base}.name`} ph="Skill group" /><Muted path={`${base}.proficiency`} ph="Advanced" /></>}
        right={<FLevel path={`${base}.level`} type={levelType} />}
      />
      <Opt><FList path={`${base}.keywords`} className="text-[0.92em] opacity-85" /></Opt>
    </>
  ),
  languages: (base, { levelType }) => (
    <Head
      left={<><Strong path={`${base}.language`} ph="Language" /><Muted path={`${base}.fluency`} ph="Fluent" /></>}
      right={<FLevel path={`${base}.level`} type={levelType} />}
    />
  ),
  interests: (base) => (
    <>
      <Strong path={`${base}.name`} ph="Interest" />
      <Opt><FList path={`${base}.keywords`} className="text-[0.92em] opacity-85" /></Opt>
    </>
  ),
  profiles: (base, _o, item) => (
    <div className="flex items-center gap-[5pt]">
      <Icon name={item.icon || 'link'} className="text-rr-primary" />
      <div className="min-w-0">
        <Strong path={`${base}.network`} ph="Network" />
        <Opt><F path={`${base}.username`} ph="handle" className="text-[0.92em] opacity-85" /></Opt>
      </div>
    </div>
  ),
  // Custom sections of type 'summary' hold one rich-text blob.
  summary: (base) => <FRich path={`${base}.content`} ph="Write something here." />,
};

const bodyFor = (type) => ITEM_BODIES[type] ?? ITEM_BODIES.projects;

// ---- section ----------------------------------------------------------------

/** Where a section's items live in the document. */
const itemsPath = (doc, id) =>
  (id === 'summary' ? 'summary' : doc.sections[id] ? `sections.${id}.items` : `customSections.#${id}.items`);

/** Where the section object itself lives. */
export const sectionPathOf = (doc, id) =>
  (id === 'summary' ? 'summary' : doc.sections[id] ? `sections.${id}` : `customSections.#${id}`);

function ItemTools({ id, index, count }) {
  const { doc, run, readOnly } = useDoc();
  if (readOnly) return null;
  const items = itemsPath(doc, id);
  const at = (i) => `${items}.${i}`;
  return (
    <span className="rr-tools no-print">
      <button type="button" className="rr-tool" disabled={index === 0} title="Move up"
        onClick={() => run([{ op: 'swap', path: at(index), with: at(index - 1) }])}>↑</button>
      <button type="button" className="rr-tool" disabled={index === count - 1} title="Move down"
        onClick={() => run([{ op: 'swap', path: at(index), with: at(index + 1) }])}>↓</button>
      <button type="button" className="rr-tool danger" title="Delete this entry"
        onClick={() => confirm('Delete this entry?') && run([{ op: 'remove', path: at(index) }])}>✕</button>
    </span>
  );
}

function SectionTools({ id }) {
  const { doc, run, readOnly } = useDoc();
  if (readOnly) return null;
  const path = sectionPathOf(doc, id);
  const sec = sectionById(doc, id);
  const isCustom = !doc.sections[id] && id !== 'summary';
  return (
    <span className="rr-tools no-print">
      <button type="button" className="rr-tool" title={sec.hidden ? 'Show this section' : 'Hide this section'}
        onClick={() => run([{ op: 'set', path: `${path}.hidden`, value: !sec.hidden }])}>{sec.hidden ? '◌' : '◉'}</button>
      {/* Removing a section from the LAYOUT is not the same as deleting it —
          taking it off the page keeps its content for later. Only custom
          sections can actually be deleted; built-ins are part of the schema. */}
      <button type="button" className="rr-tool danger" title={isCustom ? 'Delete this section' : 'Take this section off the page'}
        onClick={() => {
          const ops = doc.metadata.layout.pages.flatMap((p, pi) => [
            ...(p.main.includes(id) ? [{ op: 'set', path: `metadata.layout.pages.${pi}.main`, value: p.main.filter((s) => s !== id) }] : []),
            ...(p.sidebar.includes(id) ? [{ op: 'set', path: `metadata.layout.pages.${pi}.sidebar`, value: p.sidebar.filter((s) => s !== id) }] : []),
          ]);
          if (isCustom) {
            if (!confirm(`Delete the “${sec.title}” section and everything in it?`)) return;
            ops.push({ op: 'remove', path: `customSections.#${id}` });
          }
          run(ops);
        }}>✕</button>
    </span>
  );
}

/**
 * One section: its heading, its items, and the controls to manage both.
 *
 * `head` lets a template replace the heading entirely (Bronzor puts it in a left
 * gutter, Kakuna centres it with a rule); everything else is shared.
 */
export function Section({ id, className = '', headingClass = '', bodyClass = '', head, gutter }) {
  const { doc, run, readOnly } = useDoc();
  const sec = sectionById(doc, id);
  if (!sec) return null;

  const isSummary = id === 'summary';
  const type = isSummary ? 'summary' : (doc.sections[id] ? id : sec.type);
  const base = isSummary ? 'summary' : itemsPath(doc, id);
  const items = isSummary ? [] : (sec.items ?? []);
  const levelType = doc.metadata.design.level.type;

  // An empty section still renders its heading so it can be filled in — it is
  // dropped at print time by `.rr-empty` in sheet.css.
  const empty = isSummary ? isEmptyHtml(sec.content) : items.length === 0;

  const heading = head
    ? head({ sec, id })
    : <h2 className={`font-semibold text-rr-primary ${headingClass}`}>
        {!doc.metadata.page.hideSectionIcons && <Icon name={sec.icon} className="mr-[4pt]" />}
        <F path={`${sectionPathOf(doc, id)}.title`} ph="Section title" />
      </h2>;

  const addItem = () => run([{ op: 'insert', path: base, value: { ...blankItem(type), id: uid() } }]);

  return (
    <section className={`rr-host ${className} ${empty ? 'rr-empty' : ''} ${sec.hidden ? 'rr-hidden' : ''}`} data-section={id}>
      <SectionTools id={id} />
      {gutter ? (
        // Bronzor/Nosepass: heading in a narrow left column, content beside it.
        <div className="grid grid-cols-[1fr_3fr] gap-x-gx">
          <div>{heading}</div>
          <div className={bodyClass}>
            {isSummary
              ? <FRich path="summary.content" ph="A few lines about who you are and what you're after." />
              : <Items {...{ id, items, base, type, levelType, sec, readOnly, addItem }} />}
          </div>
        </div>
      ) : (
        <>
          {heading}
          <div className={bodyClass}>
            {isSummary
              ? <FRich path="summary.content" ph="A few lines about who you are and what you're after." />
              : <Items {...{ id, items, base, type, levelType, sec, readOnly, addItem }} />}
          </div>
        </>
      )}
    </section>
  );
}

function Items({ id, items, base, type, levelType, sec, readOnly, addItem }) {
  return (
    <>
      <div className="grid gap-x-gx gap-y-gy" style={{ gridTemplateColumns: `repeat(${sec.columns || 1}, minmax(0, 1fr))` }}>
        {items.map((item, i) => (
          <div key={item.id} className={`rr-host ${item.hidden ? 'rr-hidden' : ''}`}>
            <ItemTools id={id} index={i} count={items.length} />
            {bodyFor(type)(`${base}.#${item.id}`, { levelType }, item)}
            {/* A link the template didn't inline is rendered under the entry. */}
            {item.website?.url && !item.website?.inlineLink
              ? <Link url={item.website.url} label={item.website.label} className="text-[0.92em]" />
              : null}
          </div>
        ))}
      </div>
      {!readOnly && (
        <button type="button" className="rr-add no-print" onClick={addItem}>
          + Add to {sec.title || 'this section'}
        </button>
      )}
    </>
  );
}
