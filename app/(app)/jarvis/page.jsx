'use client';

import dynamic from 'next/dynamic';
import { Card } from '@/components/ui/card';

// ssr:false is mandatory, not an optimisation: holoRenderer.js builds a
// three.js WebGLRenderer and touches `window`/`document` at module scope, which
// throws during a server render. It was `lazy(() => import(...))` under Vite,
// which never server-rendered at all.
//
// The face itself is untouched — per CLAUDE.md it is a STILL SCULPT by user
// demand (no blink, no jaw, ember only). LOOK.big/LOOK.mini and THEMES.ember in
// holoRenderer.js are not this migration's business.
const Jarvis = dynamic(() => import('@/components/jarvis/Jarvis'), {
  ssr: false,
  loading: () => <Card className="text-muted-foreground" style={{ margin: 24 }}>Waking Spidey…</Card>,
});

export default function Page() {
  return <Jarvis />;
}
