'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { useAgentEnabled } from '@/lib/agentmode';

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
  const agentOn = useAgentEnabled();

  // Lite mode. The sidebar and palette already hide this route, but it stays
  // reachable by URL (and by a stale bookmark), so it explains itself rather
  // than mounting a three.js stage in front of an agent that will refuse.
  if (!agentOn) {
    return (
      <Card style={{ margin: 24, maxWidth: 620 }}>
        <CardTitleEmber>Spidey is off</CardTitleEmber>
        <p className="muted" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
          This copy of HQ is running in <strong>lite mode</strong> — no AI at all. Everything
          else works exactly as it does with the agent on; nothing here is degraded, it
          simply isn’t installed.
        </p>
        <p className="muted" style={{ fontSize: 13.5, lineHeight: 1.6, marginTop: 10 }}>
          To bring Spidey up: run <code>npm run os:model</code> in the HQ folder — it installs the
          free, fully-local brain (Ollama), pulls a model sized to your RAM, and switches the AI
          on for you. Already have one? Just flip <em>Enable the AI</em> in{' '}
          <Link href="/settings">Settings</Link> and reload.
        </p>
      </Card>
    );
  }

  return <Jarvis />;
}
