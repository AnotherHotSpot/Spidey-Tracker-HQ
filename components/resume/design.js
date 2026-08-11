// The design surface: which templates exist, and the fonts/colours the Design
// bar offers. Replaces the old components/pages/resumeTemplates.js.
//
// Fonts are BUNDLED @fontsource packages, imported by components/resume/fonts.js.
// Upstream Reactive Resume loads them from Google Fonts at render time; HQ is
// offline-first, so anything not in this list simply isn't offered. An imported
// rxresu.me document naming a font we don't bundle falls back to the body stack
// visibly rather than silently rendering in something else.

export const TEMPLATES = {
  onyx: {
    name: 'Onyx',
    blurb: 'Single column, ruled header. The safe, readable default.',
  },
  rhyhorn: {
    name: 'Rhyhorn',
    blurb: 'The plainest — left-aligned header, pipe-separated contacts.',
  },
  kakuna: {
    name: 'Kakuna',
    blurb: 'Centred and minimal, with centred section rules.',
  },
  bronzor: {
    name: 'Bronzor',
    blurb: 'Headings in a left gutter, content in a wide column.',
  },
  nosepass: {
    name: 'Nosepass',
    blurb: 'Europass-style: dates in the gutter beside each entry.',
  },
};

export const TEMPLATE_LIST = Object.entries(TEMPLATES).map(([id, t]) => ({ id, ...t }));

/** Bundled families. `stack` is the CSS fallback chain if the webfont misses. */
export const FONTS = {
  'IBM Plex Serif': { stack: "'IBM Plex Serif', Georgia, serif", kind: 'serif' },
  'IBM Plex Sans': { stack: "'IBM Plex Sans', 'Segoe UI', sans-serif", kind: 'sans' },
  Merriweather: { stack: "'Merriweather', Georgia, serif", kind: 'serif' },
  'EB Garamond': { stack: "'EB Garamond', Palatino, Georgia, serif", kind: 'serif' },
  Lato: { stack: "'Lato', 'Helvetica Neue', Arial, sans-serif", kind: 'sans' },
  'Source Sans 3': { stack: "'Source Sans 3', 'Segoe UI', sans-serif", kind: 'sans' },
  'Roboto Condensed': { stack: "'Roboto Condensed', 'Arial Narrow', sans-serif", kind: 'sans' },
  'JetBrains Mono': { stack: "'JetBrains Mono', Consolas, monospace", kind: 'mono' },
};

export const FONT_NAMES = Object.keys(FONTS);

/** CSS stack for a family name, falling back visibly for unbundled fonts. */
export const fontStack = (family) =>
  FONTS[family]?.stack ?? `'${String(family || '').replace(/'/g, '')}', Georgia, serif`;

/** Accent swatches. Stored as rgba() strings to match the v5 schema. */
export const ACCENTS = [
  'rgba(220, 38, 38, 1)',   // red
  'rgba(37, 99, 168, 1)',   // blue
  'rgba(20, 17, 15, 1)',    // near-black
  'rgba(15, 118, 110, 1)',  // teal
  'rgba(120, 53, 15, 1)',   // brown
  'rgba(91, 33, 182, 1)',   // violet
  'rgba(4, 120, 87, 1)',    // green
  'rgba(190, 88, 12, 1)',   // orange
];

/** How a 0–5 proficiency level is drawn. Upstream hardcodes this per template;
 *  v5 made it a document setting, so it's one shared widget. */
export const LEVEL_TYPES = [
  { id: 'hidden', name: 'Hidden' },
  { id: 'circle', name: 'Dots' },
  { id: 'square', name: 'Squares' },
  { id: 'rectangle', name: 'Bars' },
  { id: 'rectangle-full', name: 'Wide bars' },
  { id: 'progress-bar', name: 'Progress bar' },
];

export const PAGE_FORMATS = [
  { id: 'a4', name: 'A4 (210 × 297 mm)' },
  { id: 'letter', name: 'Letter (8.5 × 11 in)' },
];

/** Human names for the built-in section keys, used by the layout editor. */
export const SECTION_LABELS = {
  summary: 'Summary', profiles: 'Profiles', experience: 'Experience',
  education: 'Education', projects: 'Projects', skills: 'Skills',
  languages: 'Languages', interests: 'Interests', awards: 'Awards',
  certifications: 'Certifications', publications: 'Publications',
  volunteer: 'Volunteering', references: 'References',
};
