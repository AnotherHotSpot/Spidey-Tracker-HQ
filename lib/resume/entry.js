// The generic "entry" vocabulary ⇄ the typed v5 item shapes.
//
// v5 types each section properly: a job has {company, position, period}, a
// degree has {school, degree, area, grade}, a certification has {title, issuer,
// date}. That's the right model for rendering — but it's a bad interface for
// two callers:
//
//   - ICE's voice tools. Making the model pick the correct one of twelve field
//     vocabularies before it can add a job is a reliable way to get `company`
//     filled in on an award. One generic vocabulary that we map is far more
//     robust, and it's the vocabulary the agent already used before the port.
//   - The legacy migration, whose rows are literally in this shape.
//
// So: `entryToItem` translates {title, organization, location, dates, bullets}
// into whatever the target section actually stores, and `itemToEntry` reverses
// it for compact reads. Both are pure.
import { bulletsToHtml, htmlToBullets } from './html.js';
import { blankItem, uid } from './schema.js';

/**
 * Where the generic `title` and `organization` land in each typed item.
 * `null` means the section has no counterpart and the value is folded into the
 * description instead of being dropped.
 */
const ALIASES = {
  experience: { title: 'position', organization: 'company', location: 'location', period: 'period' },
  education: { title: 'degree', organization: 'school', location: 'location', period: 'period' },
  volunteer: { title: null, organization: 'organization', location: 'location', period: 'period' },
  projects: { title: 'name', organization: null, location: null, period: 'period' },
  awards: { title: 'title', organization: 'awarder', location: null, period: 'date' },
  certifications: { title: 'title', organization: 'issuer', location: null, period: 'date' },
  publications: { title: 'title', organization: 'publisher', location: null, period: 'date' },
  references: { title: 'name', organization: 'position', location: null, period: null },
  profiles: { title: 'network', organization: 'username', location: null, period: null },
  skills: { title: 'name', organization: 'proficiency', location: null, period: null },
  interests: { title: 'name', organization: null, location: null, period: null },
  languages: { title: 'language', organization: 'fluency', location: null, period: null },
  summary: { title: null, organization: null, location: null, period: null },
};

export const aliasesFor = (type) => ALIASES[type] ?? ALIASES.projects;

/** Sections that keep their list content as keywords rather than prose. */
const KEYWORD_SECTIONS = new Set(['skills', 'interests']);

/** start/end/current → the single freeform period string v5 stores. */
export function composePeriod({ period, start_date: start, end_date: end, current }) {
  if (period !== undefined) return String(period ?? '');
  const a = (start || '').trim();
  const b = current ? 'Present' : (end || '').trim();
  if (a && b) return `${a} – ${b}`;
  return a || b || '';
}

/**
 * Generic entry → a typed item for `type`.
 * `base` is the existing item when patching, so omitted fields are preserved.
 */
export function entryToItem(type, entry = {}, base = null) {
  const a = aliasesFor(type);
  const item = base ? { ...base } : { ...blankItem(type), id: uid() };
  const lead = [];

  if (entry.title !== undefined) {
    if (a.title) item[a.title] = String(entry.title ?? '');
    else if (entry.title) lead.push(String(entry.title));
  }
  if (entry.organization !== undefined) {
    if (a.organization) item[a.organization] = String(entry.organization ?? '');
    else if (entry.organization) lead.push(String(entry.organization));
  }
  if (entry.location !== undefined && a.location) item[a.location] = String(entry.location ?? '');

  const wantsPeriod = ['period', 'start_date', 'end_date', 'current'].some((k) => entry[k] !== undefined);
  if (wantsPeriod && a.period) item[a.period] = composePeriod(entry);

  if (entry.bullets !== undefined) {
    if (KEYWORD_SECTIONS.has(type)) item.keywords = (entry.bullets ?? []).map((b) => String(b).trim()).filter(Boolean);
    else item.description = bulletsToHtml(entry.bullets);
  }
  if (entry.description !== undefined) item.description = String(entry.description ?? '');
  if (entry.keywords !== undefined) item.keywords = (entry.keywords ?? []).map(String);
  if (entry.level !== undefined && 'level' in item) item.level = Number(entry.level) || 0;
  if (entry.url !== undefined) item.website = { ...(item.website ?? {}), url: String(entry.url ?? ''), label: item.website?.label ?? '' };

  // A value with nowhere typed to go becomes a lead paragraph rather than being
  // silently dropped — losing the user's words is never the right failure.
  if (lead.length) {
    const p = `<p>${lead.join(' — ').replace(/</g, '&lt;')}</p>`;
    item.description = `${p}${item.description ?? ''}`;
  }
  return item;
}

/** Typed item → the generic entry shape, for compact agent reads. */
export function itemToEntry(type, item = {}) {
  const a = aliasesFor(type);
  const out = { id: item.id };
  if (a.title && item[a.title]) out.title = item[a.title];
  if (a.organization && item[a.organization]) out.organization = item[a.organization];
  if (a.location && item[a.location]) out.location = item[a.location];
  if (a.period && item[a.period]) out.period = item[a.period];
  if (item.hidden) out.hidden = true;

  const bullets = KEYWORD_SECTIONS.has(type)
    ? (item.keywords ?? [])
    : htmlToBullets(item.description ?? '');
  if (bullets.length) out.bullets = bullets;
  if (item.website?.url) out.url = item.website.url;
  if (item.level) out.level = item.level;
  return out;
}
