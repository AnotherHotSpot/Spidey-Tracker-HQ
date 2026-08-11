// The document shell — replaces frontend/index.html.
//
// Import order matters: globals.css establishes Tailwind + the ember tokens,
// then legacy.css (the old hand-rolled stylesheet, copied verbatim) lands on
// top so unconverted pages keep their exact look while the migration proceeds
// page by page. legacy.css shrinks to nothing and is deleted in the final
// phase — anything still in it is a page that has not been converted yet.
// globals.css pulls in legacy.css itself, into the `legacy` cascade layer —
// see the layer note there. Importing legacy.css here instead would land it
// UNLAYERED, which outranks every Tailwind utility.
// Spidey Tracker pixel fonts, bundled locally (offline-first — no Google Fonts
// CDN). Bitcount Prop Single is the dotted headline face spideytracker.com
// uses for its wordmark; VT323 stands in for its commercial PF Videotext Pro
// body face (same videotext/teletext pixel genre, OFL licensed).
import '@fontsource/bitcount-prop-single/400.css';
import '@fontsource/bitcount-prop-single/600.css';
import '@fontsource/bitcount-prop-single/800.css';
import '@fontsource/vt323/400.css';
import './globals.css';

// The HQ spider favicon, built from the shared mark (components/spiderMark.jsx)
// so it can never drift from the sidebar logo again.
import { SPIDER_MARK } from '@/components/spiderMark';

const FAVICON =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>" +
  "<defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'>" +
  "<stop offset='0' stop-color='%23ff4655'/>" +
  "<stop offset='1' stop-color='%23e11f2f'/></linearGradient></defs>" +
  "<g fill='url(%23g)'>" +
  SPIDER_MARK.legs.map((d) => `<path d='${d}'/>`).join('') +
  `<circle cx='${SPIDER_MARK.head.cx}' cy='${SPIDER_MARK.head.cy}' r='${SPIDER_MARK.head.r}'/>` +
  `<ellipse cx='${SPIDER_MARK.thorax.cx}' cy='${SPIDER_MARK.thorax.cy}' rx='${SPIDER_MARK.thorax.rx}' ry='${SPIDER_MARK.thorax.ry}'/>` +
  `<path d='${SPIDER_MARK.abdomen}'/></g></svg>`;

export const metadata = {
  title: 'HQ V1 — Life Manager',
  manifest: '/manifest.webmanifest',
  icons: { icon: FAVICON, apple: '/icon-256.png' },
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent' },
};

export const viewport = {
  themeColor: '#041028',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      {/* spellCheck: native spell-check for every text field inside (browsers
          auto-skip date/time/number/email inputs). Was on .content in the old
          Layout.jsx:205. */}
      <body spellCheck={true}>{children}</body>
    </html>
  );
}
