// Bundled résumé webfonts.
//
// Imported by components/pages/Resume.jsx ONLY — deliberately not from
// app/layout.jsx. These eight families exist for the printed sheet; loading
// them app-wide would ship ~8 families of CSS and woff2 to every tab that has
// nothing to do with résumés.
//
// HQ is offline-first. Upstream Reactive Resume pulls fonts from Google at
// render time via webfontloader; these are local npm packages served by our own
// server, so a résumé renders identically with the network unplugged. Adding a
// family here also means adding it to FONTS in ./design.js, or the picker won't
// offer it.
import '@fontsource/ibm-plex-serif/400.css';
import '@fontsource/ibm-plex-serif/500.css';
import '@fontsource/ibm-plex-serif/600.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/merriweather/400.css';
import '@fontsource/merriweather/700.css';
import '@fontsource/eb-garamond/400.css';
import '@fontsource/eb-garamond/600.css';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import '@fontsource/source-sans-3/400.css';
import '@fontsource/source-sans-3/600.css';
import '@fontsource/roboto-condensed/400.css';
import '@fontsource/roboto-condensed/700.css';
import '@fontsource/jetbrains-mono/400.css';

// Phosphor icon webfont — the glyphs templates reference as `ph ph-<name>`.
// Replaces upstream's <img src="https://cdn.simpleicons.org/…"> brand icons,
// which would have been a fourth outbound network dependency.
import '@phosphor-icons/web/regular';
import '@phosphor-icons/web/bold';
