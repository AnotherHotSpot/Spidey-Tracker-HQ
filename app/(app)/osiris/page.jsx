'use client';

import dynamic from 'next/dynamic';
import { Card } from '@/components/ui/card';

// ssr:false is mandatory, same reason as app/(app)/map/page.jsx: MapLibre reads
// `window` at import time and throws in a server render. It also keeps the
// ~24k-line OSIRIS console out of every other page's bundle — it only loads
// when this route is visited.
const OsirisConsole = dynamic(() => import('@/components/osiris/OsirisConsole'), {
  ssr: false,
  loading: () => (
    <Card className="text-muted-foreground" style={{ margin: 24 }}>Loading Spidey Map…</Card>
  ),
});

export default function Page() {
  // The console is `absolute inset-0` and needs a positioned, full-bleed box to
  // fill. `.content` is padded for ordinary pages, so this route opts out via
  // .osiris-fullbleed (app/globals.css) rather than changing the shared shell.
  return (
    <div className="osiris-fullbleed">
      <OsirisConsole />
    </div>
  );
}
