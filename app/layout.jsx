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
import './globals.css';

// The HQ flame, mirrored from the old index.html favicon and Layout's FlameLogo.
const FAVICON =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>" +
  "<defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'>" +
  "<stop offset='0' stop-color='%23ffbf47'/><stop offset='.45' stop-color='%23ff6a3a'/>" +
  "<stop offset='1' stop-color='%23e2401f'/></linearGradient></defs>" +
  "<path fill='url(%23g)' d='M16 1.5c.9 5.6-1.8 8.6-4.6 11.7C8.9 16 7 18.6 7 22a9 9 0 0 0 18 0c0-3.4-1.9-6-4.4-8.8C17.8 10 15.1 7 16 1.5z'/>" +
  "<path fill='%23ffe9b8' d='M16 13.5c.6 3-.9 4.6-2.4 6.2-1.2 1.3-2.1 2.6-2.1 4.3a4.5 4.5 0 0 0 9 0c0-1.7-.9-3-2.1-4.3-1.5-1.6-3-3.2-2.4-6.2z'/></svg>";

export const metadata = {
  title: 'HQ — Life Manager',
  manifest: '/manifest.webmanifest',
  icons: { icon: FAVICON, apple: '/icon-256.png' },
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent' },
};

export const viewport = {
  themeColor: '#140806',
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
