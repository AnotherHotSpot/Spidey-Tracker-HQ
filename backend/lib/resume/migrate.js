// One-time migration: HQ's legacy relational résumés → the v5 JSON document.
//
// Legacy shape (v0.37.0–v0.110.x): `resumes` + `resume_sections`
// (kind 'text'|'entries') + `resume_entries` (title/organization/location/
// start_date/end_date/current/bullets). One entry shape served jobs, degrees,
// skills and awards alike, so migrating means GUESSING which typed v5 section
// each free-text heading meant. The guesses are in SECTION_MATCHERS and they are
// deliberately generous: a heading we don't recognise becomes a custom section
// rather than being dropped or force-fitted.
//
// Nothing is destroyed. Every migrated résumé keeps its exact pre-migration
// `getFullResume()` output in `resumes.legacy_json` — that column IS the
// rollback path, and unlike keeping the old tables around it cannot drift away
// from the row it belongs to.
//
// This module takes `db` as an argument instead of importing it: backend/db.js
// calls the migration during its own schema singleton, and importing db.js back
// from here would close an ESM cycle.
import { safeDoc, defaultResumeData, uid, SECTION_KEYS } from '../../../lib/resume/schema.js';
import { textToHtml } from '../../../lib/resume/html.js';
import { entryToItem } from '../../../lib/resume/entry.js';
import { rgba } from '../../../lib/resume/color.js';

// FIRST MATCH WINS, so ordering is load-bearing and the general patterns go
// LAST. Two traps this ordering exists to avoid, both found against real data:
//   - "Professional Certifications" must reach `certifications`. An earlier
//     draft had /professional/ as an alternative on the experience pattern, so
//     it claimed the certifications heading AND then the real "Professional
//     Experience" section found `experience` taken and was demoted to a custom
//     section. `experience` now matches the word "experience" and friends only.
//   - "Technical Projects" must reach `projects` before the skills pattern
//     (which matches /technical/) can take it.
const SECTION_MATCHERS = [
  [/^(summary|objective|profile|about|overview)/i, 'summary'],
  [/(certification|licen[cs]e|credential)/i, 'certifications'],
  [/(education|academic|schooling|degree)/i, 'education'],
  [/(award|honou?r|achievement|distinction)/i, 'awards'],
  [/(publication|paper|talk|conference)/i, 'publications'],
  [/(volunteer|community service)/i, 'volunteer'],
  [/(language)/i, 'languages'],
  [/(interest|hobb|activit)/i, 'interests'],
  [/(reference)/i, 'references'],
  [/(project|portfolio)/i, 'projects'],
  [/(skill|technolog|technical|competenc|proficien|expertise|tool|stack)/i, 'skills'],
  [/(experience|employment|work history|career|internship)/i, 'experience'],
];

export const matchSectionKey = (title) =>
  SECTION_MATCHERS.find(([re]) => re.test(String(title || '').trim()))?.[1] ?? null;

// Phosphor glyph per known network, so migrated profiles render with the right
// icon instead of a generic link. HQ bundles @phosphor-icons/web locally —
// upstream's BrandIcon fetches from cdn.simpleicons.org, which we do not do.
const NETWORK_ICONS = {
  linkedin: 'linkedin-logo', github: 'github-logo', gitlab: 'gitlab-logo', x: 'x-logo',
  twitter: 'twitter-logo', mastodon: 'mastodon-logo', instagram: 'instagram-logo',
  facebook: 'facebook-logo', youtube: 'youtube-logo', twitch: 'twitch-logo',
  dribbble: 'dribbble-logo', behance: 'behance-logo', medium: 'medium-logo',
  stackoverflow: 'stack-overflow-logo', discord: 'discord-logo', telegram: 'telegram-logo',
  codepen: 'codepen-logo', devto: 'dev-to-logo', hackerrank: 'code', tryhackme: 'shield-check',
  hackthebox: 'shield-check', kaggle: 'chart-line', portfolio: 'globe',
};

/** Legacy `{label,url}` → a v5 Profiles item. */
export function profileFromLink(l) {
  const url = (l.url || '').trim();
  const label = (l.label || '').trim();
  let host = '';
  let handle = '';
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^www\./, '');
    // The last non-empty path segment is the handle on essentially every
    // profile URL (/in/<handle>, /u/<handle>, /p/<handle>, /<handle>).
    handle = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
  } catch { /* not a URL — fall back to the label alone */ }

  const network = label || host.split('.')[0] || 'Link';
  const slug = network.toLowerCase().replace(/[^a-z]/g, '');
  return {
    id: uid(), hidden: false,
    icon: NETWORK_ICONS[slug] || '', iconColor: '',
    network,
    // Don't echo the network name back as the username — "LinkedIn / LinkedIn"
    // is what the naive mapping produces and it reads like a bug on the sheet.
    username: handle && handle.toLowerCase() !== slug ? handle : '',
    website: { url, label, inlineLink: false },
  };
}

// A legacy entry row already IS the generic entry vocabulary
// ({title, organization, location, start_date, end_date, current, bullets}), so
// the mapping to typed v5 items is the same one ICE's tools use — see
// lib/resume/entry.js. Shared rather than duplicated: two copies of that table
// would drift, and the drift would surface as an award whose "awarder" is blank
// only when it arrived by migration and not by voice.
const toItem = (key, e) => entryToItem(key, e);

/**
 * Legacy `getFullResume()` output → a v5 ResumeData document.
 * Exported separately from the DB pass so it can be unit-tested without a DB.
 */
export function legacyToV5(legacy) {
  const doc = defaultResumeData();

  doc.basics.name = legacy.full_name || '';
  doc.basics.headline = legacy.headline || '';
  doc.basics.email = legacy.email || '';
  doc.basics.phone = legacy.phone || '';
  doc.basics.location = legacy.location || '';

  // Legacy `links: [{label,url}]` has no real counterpart in `basics`; v5 models
  // them as Profiles entries, which is also where every template renders them.
  for (const l of legacy.links || []) {
    if (!l || (!l.url && !l.label)) continue;
    doc.sections.profiles.items.push(profileFromLink(l));
  }

  // A heading can only claim a built-in section once; a second "Experience"
  // becomes a custom section so its entries survive instead of overwriting.
  const claimed = new Set();
  const order = [];   // section ids, in the order the user had them

  for (const s of legacy.sections || []) {
    const entries = s.entries || [];
    const title = (s.title || '').trim();
    const isProse = s.kind === 'text' && entries.length === 0;
    const key = matchSectionKey(title);

    if (key === 'summary' && isProse) {
      doc.summary.title = title || 'Summary';
      doc.summary.content = textToHtml(s.body);
      order.push('summary');
      continue;
    }

    if (isProse) {
      // A prose section that isn't the summary → a custom section of type
      // 'summary' (upstream's one-rich-text-blob item shape).
      const id = uid();
      doc.customSections.push({
        id, type: 'summary', title: title || 'Notes', icon: '', columns: 1,
        hidden: false, keepTogether: false, startOnNewPage: false,
        items: [{ id: uid(), hidden: false, content: textToHtml(s.body) }],
      });
      order.push(id);
      continue;
    }

    if (key && key !== 'summary' && !claimed.has(key)) {
      claimed.add(key);
      doc.sections[key].title = title || doc.sections[key].title;
      doc.sections[key].items.push(...entries.map((e) => toItem(key, e)));
      order.push(key);
      continue;
    }

    // Unrecognised heading (or a duplicate) → a custom section, typed by the
    // best guess so the right form fields and renderer are used.
    const type = key && key !== 'summary' ? key : 'projects';
    const id = uid();
    doc.customSections.push({
      id, type, title: title || 'Section', icon: '', columns: 1,
      hidden: false, keepTogether: false, startOnNewPage: false,
      items: entries.map((e) => toItem(type, e)),
    });
    order.push(id);
  }

  // THE LAYOUT IS WHAT RENDERS, not `sections` — a section missing from every
  // page is invisible with no error (see docWarnings). So the page list is built
  // from what this résumé actually has, in the user's own order, and every
  // remaining built-in goes to the sidebar so adding an item later isn't a
  // mystery about why nothing appeared.
  const rest = ['summary', ...SECTION_KEYS].filter((k) => !order.includes(k));
  doc.metadata.layout.pages = [{ fullWidth: false, main: order, sidebar: rest }];

  applyLegacyStyle(doc, legacy.style || {});
  return safeDoc(doc);
}

// Legacy `resumes.style` = {template, font, accent, size, density}. The five old
// CSS presets map onto the ported templates by character, not by name.
const TEMPLATE_MAP = {
  classic: 'onyx', modern: 'rhyhorn', elegant: 'nosepass', compact: 'kakuna', minimal: 'bronzor',
};
// Legacy fonts were system stacks; the bundled @fontsource families are the
// nearest equivalents (HQ is offline — no webfont fetches, ever).
const FONT_MAP = {
  georgia: 'Merriweather', palatino: 'EB Garamond', cambria: 'IBM Plex Serif',
  segoe: 'IBM Plex Sans', arial: 'Lato', consolas: 'JetBrains Mono',
};
const SIZE_MAP = { s: 9, m: 10, l: 11.5 };
const DENSITY_MAP = { compact: { lineHeight: 1.3, gapY: 4 }, normal: { lineHeight: 1.5, gapY: 6 }, relaxed: { lineHeight: 1.7, gapY: 9 } };

export function applyLegacyStyle(doc, style) {
  const m = doc.metadata;
  m.template = TEMPLATE_MAP[style.template] || m.template;
  if (style.accent) m.design.colors.primary = rgba(style.accent, 1, m.design.colors.primary);

  const family = FONT_MAP[style.font];
  if (family) { m.typography.body.fontFamily = family; m.typography.heading.fontFamily = family; }

  const size = SIZE_MAP[style.size];
  if (size) { m.typography.body.fontSize = size; m.typography.heading.fontSize = Math.round(size * 1.4 * 10) / 10; }

  const density = DENSITY_MAP[style.density];
  if (density) {
    m.typography.body.lineHeight = density.lineHeight;
    m.typography.heading.lineHeight = density.lineHeight;
    m.page.gapY = density.gapY;
  }
  return doc;
}

// ---- the DB pass ------------------------------------------------------------

const tableExists = (db, name) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name);

/** Rebuild the legacy document tree for one résumé, straight from the rows. */
function readLegacy(db, row) {
  const parse = (raw, fallback) => {
    try { const v = JSON.parse(raw); return v ?? fallback; } catch { return fallback; }
  };
  const sections = db
    .prepare('SELECT * FROM resume_sections WHERE resume_id = ? ORDER BY sort_order, id')
    .all(row.id);
  const entryStmt = db.prepare('SELECT * FROM resume_entries WHERE section_id = ? ORDER BY sort_order, id');
  return {
    ...row,
    is_master: !!row.is_master,
    links: parse(row.links, []),
    style: parse(row.style, {}),
    sections: sections.map((s) => ({
      ...s,
      entries: entryStmt.all(s.id).map((e) => ({ ...e, current: !!e.current, bullets: parse(e.bullets, []) })),
    })),
  };
}

/**
 * Give every résumé still on the legacy schema a `data` document. Idempotent and
 * a no-op on fresh databases (which never had the old tables), so it is safe to
 * run on every boot.
 *
 * Returns {migrated, skipped} for the boot log.
 */
export function migrateLegacyResumes(db) {
  if (!tableExists(db, 'resumes')) return { migrated: 0, skipped: 0 };

  const pending = db.prepare("SELECT * FROM resumes WHERE data IS NULL OR TRIM(COALESCE(data,'')) = ''").all();
  if (!pending.length) return { migrated: 0, skipped: 0 };

  const hasLegacyTables = tableExists(db, 'resume_sections') && tableExists(db, 'resume_entries');
  const upd = db.prepare('UPDATE resumes SET data = ?, legacy_json = ?, schema_version = 1 WHERE id = ?');

  let migrated = 0;
  let skipped = 0;
  db.exec('BEGIN'); // node:sqlite has no .transaction()
  try {
    for (const row of pending) {
      // A row with no legacy tree to convert (fresh DB, or a résumé created
      // after the tables went away) just gets an empty document seeded from its
      // contact columns — never left with data IS NULL, which would make it
      // unopenable.
      const legacy = hasLegacyTables
        ? readLegacy(db, row)
        : { ...row, links: [], style: {}, sections: [] };
      let doc;
      try {
        doc = legacyToV5(legacy);
      } catch {
        doc = legacyToV5({ ...legacy, sections: [] });
        skipped += 1;
      }
      upd.run(JSON.stringify(doc), hasLegacyTables ? JSON.stringify(legacy) : null, row.id);
      migrated += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { migrated, skipped };
}
