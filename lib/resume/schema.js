// The résumé document schema — a port of Reactive Resume v5's `ResumeData`.
//
// WHY THEIR SCHEMA AND NOT OURS: HQ used to model a résumé as generic rows
// (section{kind:'text'|'entries'} → entry{title,organization,dates,bullets}),
// which meant one shape had to serve jobs, degrees, skills and awards alike.
// Reactive Resume types each of the 12 sections properly, and — the reason we
// adopted THEIR field names verbatim rather than inventing our own — a document
// in this shape round-trips with rxresu.me: export from HQ, open it there, bring
// it back. `backend/test/resume-import.test.js` guards that round-trip; if you
// rename a field here to something you like better, you break it.
//
// Upstream reference: packages/schema/src/resume/data.ts at v5.2.x.
// Deviations from upstream are marked `HQ:` and each says why.
//
// EVERY field carries .catch()/.default(). Parsing REPAIRS, it never rejects —
// a résumé that fails validation would be a résumé the user cannot open, and
// there is no second copy. `safeDoc()` is the only entry point; use it.
import { z } from 'zod';
import { sanitizeHtml } from './html.js';

export const SCHEMA_VERSION = 1;

/** Section keys, in the order a new résumé lists them. */
export const SECTION_KEYS = [
  'profiles', 'experience', 'education', 'projects', 'skills', 'languages',
  'interests', 'awards', 'certifications', 'publications', 'volunteer', 'references',
];

/** HQ: only the templates we have actually ported. Upstream ships 15. */
export const TEMPLATE_IDS = ['onyx', 'rhyhorn', 'kakuna', 'bronzor', 'nosepass'];
export const DEFAULT_TEMPLATE = 'onyx';

export const PAGE_FORMATS = { a4: { width: 210, height: 297 }, letter: { width: 216, height: 279 } };

export const uid = () => (globalThis.crypto?.randomUUID
  ? globalThis.crypto.randomUUID()
  : `id-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`);

// ---- leaf helpers -----------------------------------------------------------

const str = (d = '') => z.string().catch(d);
const bool = (d = false) => z.boolean().catch(d);
const num = (min, max, d) => z.number().min(min).max(max).catch(d);

/**
 * An object that repairs to a FULLY-POPULATED default instead of `{}`.
 *
 * Plain `.catch({})` looks right and is a trap: zod does not validate the catch
 * value, so a junk `metadata` would yield a literal `{}` and every read of
 * `metadata.page.format` downstream would throw on undefined. Re-parsing `{}`
 * through the same shape lets each field's own .catch() fill itself in.
 */
const obj = (shape) => {
  const base = z.object(shape);
  return base.catch(() => base.parse({}));
};

// Rich text is sanitized AS IT IS PARSED, so the agent lane, the import lane and
// the ops endpoint are all covered by one rule instead of three call sites that
// might forget. See lib/resume/html.js for why this matters in Electron.
const rich = () => z.string().catch('').transform(sanitizeHtml);

const website = obj({ url: str(), label: str(), inlineLink: bool(false) });

const baseItem = { id: z.string().catch(uid), hidden: bool(false) };

// ---- items ------------------------------------------------------------------

const itemSchemas = {
  profiles: obj({ ...baseItem, icon: str(), iconColor: str(), network: str(), username: str(), website }),
  experience: obj({
    ...baseItem,
    company: str(), position: str(), location: str(), period: str(), website,
    description: rich(),
    roles: z.array(obj({ id: z.string().catch(uid), position: str(), period: str(), description: rich() })).catch(() => []),
  }),
  education: obj({
    ...baseItem,
    school: str(), degree: str(), area: str(), grade: str(), location: str(), period: str(), website,
    description: rich(),
  }),
  projects: obj({ ...baseItem, name: str(), period: str(), website, description: rich() }),
  skills: obj({
    ...baseItem,
    icon: str(), iconColor: str(), name: str(), proficiency: str(),
    level: num(0, 5, 0), keywords: z.array(z.string()).catch(() => []),
  }),
  languages: obj({ ...baseItem, language: str(), fluency: str(), level: num(0, 5, 0) }),
  interests: obj({ ...baseItem, icon: str(), iconColor: str(), name: str(), keywords: z.array(z.string()).catch(() => []) }),
  awards: obj({ ...baseItem, title: str(), awarder: str(), date: str(), website, description: rich() }),
  certifications: obj({ ...baseItem, title: str(), issuer: str(), date: str(), website, description: rich() }),
  publications: obj({ ...baseItem, title: str(), publisher: str(), date: str(), website, description: rich() }),
  volunteer: obj({ ...baseItem, organization: str(), location: str(), period: str(), website, description: rich() }),
  references: obj({ ...baseItem, name: str(), position: str(), website, phone: str(), description: rich() }),
};

/** The field on each item that acts as its display name — used by the agent
 *  tools to resolve "the Acme job" and by summarize() for event payloads. */
export const TITLE_FIELD = {
  profiles: 'network', experience: 'company', education: 'school', projects: 'name',
  skills: 'name', languages: 'language', interests: 'name', awards: 'title',
  certifications: 'title', publications: 'title', volunteer: 'organization', references: 'name',
};

export const itemSchemaFor = (key) => itemSchemas[key] ?? itemSchemas.projects;

/** A blank item of the given section type, ready to be typed into. */
export function blankItem(key) {
  return itemSchemaFor(key).parse({ id: uid() });
}

// ---- sections ---------------------------------------------------------------

const DEFAULT_TITLES = {
  profiles: 'Profiles', experience: 'Experience', education: 'Education', projects: 'Projects',
  skills: 'Skills', languages: 'Languages', interests: 'Interests', awards: 'Awards',
  certifications: 'Certifications', publications: 'Publications', volunteer: 'Volunteering',
  references: 'References',
};

const DEFAULT_ICONS = {
  profiles: 'messenger-logo', experience: 'briefcase', education: 'graduation-cap',
  projects: 'code-simple', skills: 'compass-tool', languages: 'translate', interests: 'football',
  awards: 'trophy', certifications: 'certificate', publications: 'books', volunteer: 'hand-heart',
  references: 'phone',
};

const sectionBase = (key) => ({
  title: str(key ? DEFAULT_TITLES[key] : ''),
  icon: str(key ? DEFAULT_ICONS[key] : ''),
  columns: z.number().int().min(1).max(6).catch(1),
  hidden: bool(false),
  keepTogether: bool(false),
  startOnNewPage: bool(false),
});

const sectionsSchema = obj(Object.fromEntries(
  SECTION_KEYS.map((k) => [k, obj({ ...sectionBase(k), items: z.array(itemSchemas[k]).catch(() => []) })]),
));

// HQ: upstream models custom sections as a zod discriminatedUnion over 14 item
// shapes. That rejects the whole section when one item drifts, which violates
// the repair-don't-reject rule above, so we keep `type` for form/render dispatch
// and validate items loosely. Round-trip fidelity is unaffected — looseObject
// preserves unknown keys rather than stripping them.
const customSectionSchema = obj({
  ...sectionBase(null),
  id: z.string().catch(uid),
  type: z.enum([...SECTION_KEYS, 'summary']).catch('projects'),
  items: z.array(z.looseObject({ id: z.string().catch(uid), hidden: bool(false) })).catch(() => []),
});

// ---- metadata ---------------------------------------------------------------

const pageSchema = obj({
  gapX: num(0, 40, 4),
  gapY: num(0, 40, 6),
  marginX: num(0, 40, 14),
  marginY: num(0, 40, 12),
  format: z.enum(['a4', 'letter']).catch('a4'),
  locale: str('en-US'),
  hideLinkUnderline: bool(false),
  hideIcons: bool(false),
  hideSectionIcons: bool(true),
});

const DEFAULT_PAGES = [{
  fullWidth: false,
  main: ['summary', 'experience', 'education', 'projects', 'volunteer', 'references'],
  sidebar: ['profiles', 'skills', 'certifications', 'awards', 'languages', 'interests', 'publications'],
}];

const layoutSchema = obj({
  sidebarWidth: num(10, 50, 35),
  pages: z.array(obj({
    fullWidth: bool(false),
    main: z.array(z.string()).catch(() => []),
    sidebar: z.array(z.string()).catch(() => []),
  })).min(1).catch(() => structuredClone(DEFAULT_PAGES)),
});

const typographyItem = (family, size, weights) => obj({
  fontFamily: str(family),
  fontWeights: z.array(z.string()).catch(() => [...weights]),
  fontSize: num(6, 24, size),
  lineHeight: num(0.5, 3, 1.5),
});

const metadataSchema = obj({
  template: z.enum(TEMPLATE_IDS).catch(DEFAULT_TEMPLATE),
  layout: layoutSchema,
  page: pageSchema,
  design: obj({
    colors: obj({
      primary: str('rgba(220, 38, 38, 1)'),
      text: str('rgba(0, 0, 0, 1)'),
      background: str('rgba(255, 255, 255, 1)'),
    }),
    level: obj({
      icon: str('star'),
      type: z.enum(['hidden', 'circle', 'square', 'rectangle', 'rectangle-full', 'progress-bar', 'icon']).catch('circle'),
    }),
  }),
  typography: obj({
    body: typographyItem('IBM Plex Serif', 10, ['400', '500']),
    heading: typographyItem('IBM Plex Serif', 14, ['600']),
  }),
  notes: str(),
});

// ---- document ---------------------------------------------------------------

export const resumeDataSchema = obj({
  picture: obj({
    hidden: bool(false),
    url: str(),
    size: num(32, 512, 80),
    rotation: num(0, 360, 0),
    aspectRatio: num(0.5, 2.5, 1),
    borderRadius: num(0, 100, 0),
    borderColor: str('rgba(0, 0, 0, 0.5)'),
    borderWidth: num(0, 40, 0),
    shadowColor: str('rgba(0, 0, 0, 0.5)'),
    shadowWidth: num(0, 40, 0),
  }),
  basics: obj({
    name: str(), headline: str(), email: str(), phone: str(), location: str(),
    website: obj({ url: str(), label: str() }),
    customFields: z.array(obj({ id: z.string().catch(uid), icon: str(), text: str(), link: str() })).catch(() => []),
  }),
  summary: obj({ ...sectionBase(null), title: str('Summary'), icon: str('article'), content: rich() }),
  sections: sectionsSchema,
  customSections: z.array(customSectionSchema).catch(() => []),
  metadata: metadataSchema,
});

/** A brand-new, empty résumé document. */
export function defaultResumeData() {
  return resumeDataSchema.parse({});
}

/**
 * Parse-and-repair. NEVER throws and NEVER returns null: a document that can't
 * be opened is worse than one that lost a field. Missing section keys are
 * back-filled, junk values fall back to defaults, ids are minted.
 */
export function safeDoc(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  let doc;
  try {
    doc = resumeDataSchema.parse(input);
  } catch {
    doc = defaultResumeData();
  }
  // Duplicate ids would make `#id` path addressing ambiguous — mint fresh ones.
  const seen = new Set();
  const fix = (item) => {
    if (!item.id || seen.has(item.id)) item.id = uid();
    seen.add(item.id);
  };
  for (const k of SECTION_KEYS) doc.sections[k].items.forEach(fix);
  for (const cs of doc.customSections) { fix(cs); cs.items.forEach(fix); }
  return doc;
}

/** Every section id that exists in the document, built-in and custom. */
export const allSectionIds = (doc) => [
  'summary', ...SECTION_KEYS, ...doc.customSections.map((c) => c.id),
];

/** The section object for an id, whether built-in or custom. */
export const sectionById = (doc, id) =>
  (id === 'summary' ? doc.summary : doc.sections[id]) ?? doc.customSections.find((c) => c.id === id) ?? null;

/**
 * Non-fatal problems worth showing the user. Upstream has no equivalent, which
 * is why a section can silently vanish there: `metadata.layout` — not
 * `sections` — decides what renders, so a section missing from every page is
 * invisible with no indication why.
 */
export function docWarnings(doc) {
  const placed = new Set(doc.metadata.layout.pages.flatMap((p) => [...p.main, ...p.sidebar]));
  const unplaced = allSectionIds(doc).filter((id) => {
    if (placed.has(id)) return false;
    if (id === 'summary') return !doc.summary.hidden && !!doc.summary.content;
    const sec = sectionById(doc, id);
    return !!sec && !sec.hidden && (sec.items?.length ?? 0) > 0;
  });
  // A page listing a section that no longer exists renders nothing — harmless,
  // but it means a delete didn't clean up after itself.
  const known = new Set(allSectionIds(doc));
  const dangling = [...placed].filter((id) => !known.has(id));
  return { unplaced, dangling };
}
