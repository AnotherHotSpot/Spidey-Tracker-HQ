'use client';

// The HQ shell — ported from frontend/src/components/Layout.jsx.
//
// Everything under (app) is a client component. HQ is a single-user local app:
// there is no latency or SEO win from RSC, and server-rendering would fork the
// data path around os_events and the Content Protocol mask. The whole UI talks
// to the same /api surface it always did.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import Embers from '@/components/Embers';
import FullscreenButton from '@/components/FullscreenButton';
import NotificationBell from '@/components/NotificationBell';
import QuickAdd from '@/components/QuickAdd';
import CommandPalette from '@/components/CommandPalette';
import MiniPlayer from '@/components/MiniPlayer';
import VoiceOrb from '@/components/os/VoiceOrb';
import LockScreen from '@/components/os/LockScreen';
import MorningBrief from '@/components/os/MorningBrief';
import ProtocolBar from '@/components/os/ProtocolBar';
import OsNavigator from '@/components/os/OsNavigator';
import { PinBadge, SpideyEyes, CornerWeb } from '@/components/TrackerPins';
import { SpiderMarkPaths } from '@/components/spiderMark';
import { api } from '@/lib/api';
import { devTabsOn } from '@/lib/devtabs';
import { useAgentEnabled } from '@/lib/agentmode';

// Nav is grouped so the sidebar stays scannable as HQ grows. Groups collapse;
// the group holding the current page opens automatically.
// Each group wears one of the tracker's sighting pins (components/TrackerPins).
const NAV_GROUPS = [
  {
    id: 'schedule', label: 'Schedule', pin: { color: 'blue', kind: 'star' },
    items: [
      { to: '/calendar', label: 'Calendar' },
      { to: '/classes', label: 'Classes' },
      { to: '/tasks', label: 'Tasks' },
    ],
  },
  {
    // The Life group is gone as of v0.127.0. People and Map moved to the Spidey
    // Map (contacts panel), Habits merged into Progress, and Budget alone did
    // not justify a group — it sits with the other two "numbers about me over
    // time" surfaces instead.
    id: 'progress', label: 'Progress', pin: { color: 'white', kind: 'star' },
    items: [
      { to: '/goals', label: 'Progress' },
      { to: '/budget', label: 'Budget' },
      { to: '/insights', label: 'Insights' },
    ],
  },
  {
    // Résumé + Internships were filed under Progress, which made "Progress"
    // mean two unrelated things. They are one workflow: the job hunt.
    id: 'career', label: 'Career', pin: { color: 'yellow', kind: 'spider' },
    items: [
      { to: '/resume', label: 'Resume' },
      { to: '/internships', label: 'Internships' },
    ],
  },
  {
    // The whole group is AI: hidden outright on a lite install (see `ai: true`
    // and useAgentEnabled below) rather than left in the sidebar pointing at
    // pages that can only apologise.
    id: 'os', label: 'OS', ai: true, pin: { color: 'red', kind: 'spider' },
    items: [
      { to: '/jarvis', label: '◆ Spidey' },
      { to: '/os/fetchers', label: 'Spidey Settings' },
      // Agent / Brain / Usage / Events are developer-facing. Hidden from the
      // nav by default; the routes stay live and the "Show developer tabs"
      // toggle in Settings reveals them again (dev: true).
      { to: '/os', label: 'Agent', dev: true },
      { to: '/os/brain', label: 'Brain', dev: true },
      { to: '/os/usage', label: 'Usage', dev: true },
      { to: '/os/events', label: 'Events', dev: true },
    ],
  },
  {
    // OSIRIS keeps its own group. Since v0.127.0 it is no longer purely a
    // global-OSINT console — it also holds Contacts, the address book that used
    // to be /people — but it stays here rather than under a personal heading:
    // the map is the thing, and the contacts ride on it.
    id: 'intel', label: 'Intel', pin: { color: 'white', kind: 'spider' },
    items: [
      { to: '/osiris', label: '◆ SPIDEY MAP' },
    ],
  },
  {
    id: 'media', label: 'Media', pin: { color: 'yellow', kind: 'star' },
    items: [
      { to: '/music', label: 'Music' },
    ],
  },
];

const groupFor = (path) =>
  NAV_GROUPS.find((g) => g.items.some((i) => i.to === path))?.id || null;

const visibleItems = (items, dev) => items.filter((i) => !i.dev || dev);

// Groups (and, later, items) marked `ai` disappear when HQ runs without an AI.
const visibleGroups = (agent) => NAV_GROUPS.filter((g) => !g.ai || agent);

// The HQ spider — the chest-emblem mark of the Spider-Man overhaul; the same
// art (components/spiderMark.jsx) drives the favicon, voice emblem, pin
// badges and Spidey Map header.
function SpiderLogo() {
  return (
    <svg className="brand-logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="hq-spider" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ff4655" />
          <stop offset="1" stopColor="#e11f2f" />
        </linearGradient>
      </defs>
      <g fill="url(#hq-spider)">
        <SpiderMarkPaths />
      </g>
    </svg>
  );
}

export default function AppLayout({ children }) {
  const pathname = usePathname();
  const [sug, setSug] = useState({ locations: [], categories: [], relationships: [], traits: [] });
  // SSR hazard: the original read localStorage during useState init, which
  // throws on the server and mismatches on hydrate. Start from the same default
  // the old code fell back to, then hydrate from storage on mount.
  const [open, setOpen] = useState(() => new Set(['schedule']));
  const [dev, setDev] = useState(false);
  // false on a lite install — no agent, so no OS group, no Spidey jump, no
  // ambient orb, no morning brief, no voice navigator.
  const agentOn = useAgentEnabled();

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('hq_nav_open') || 'null');
      if (saved) setOpen(new Set(saved));
    } catch { /* keep the default */ }
    setDev(devTabsOn());
  }, []);

  // React to the Settings toggle (same tab: custom event; other tabs: storage).
  useEffect(() => {
    const sync = () => setDev(devTabsOn());
    window.addEventListener('hq-devtabs', sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('hq-devtabs', sync); window.removeEventListener('storage', sync); };
  }, []);

  // A click, a key or the wheel keeps HQ unlocked: the idle lock counts this and
  // nothing else (server.js). At most every 20 seconds, as the shortest idle time
  // is a minute. A locked HQ answers 423, which raises the lock screen.
  useEffect(() => {
    let last = 0;
    const onInput = () => {
      if (Date.now() - last < 20_000) return;
      last = Date.now();
      api.get('/os/health', { headers: { 'X-HQ-Input': '1' } }).catch(() => {});
    };
    const kinds = ['pointerdown', 'keydown', 'wheel'];
    kinds.forEach((k) => window.addEventListener(k, onInput, { passive: true }));
    return () => kinds.forEach((k) => window.removeEventListener(k, onInput));
  }, []);

  // Refresh autocomplete suggestions on each navigation so newly-entered
  // locations/categories show up without a reload.
  useEffect(() => {
    api.get('/suggestions').then(setSug).catch(() => {});
  }, [pathname]);

  // The group containing the current page always opens (never auto-closes).
  useEffect(() => {
    const g = groupFor(pathname);
    if (g && !open.has(g)) {
      const next = new Set(open); next.add(g);
      setOpen(next);
      localStorage.setItem('hq_nav_open', JSON.stringify([...next]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  function toggleGroup(id) {
    const next = new Set(open);
    if (next.has(id)) next.delete(id); else next.add(id);
    setOpen(next);
    localStorage.setItem('hq_nav_open', JSON.stringify([...next]));
  }

  const onJarvis = pathname === '/jarvis';
  return (
    <div className="app">
      {/* First child, and rendered on every route: the lock overlay covers the
          whole shell. It returns null unless the server reports HQ as locked,
          so it costs nothing when the lock is off or not enrolled. The real
          enforcement is server-side (server.js 423s /api/* while locked) — this
          is the way in, not the wall. */}
      <LockScreen />
      <Embers />
      <CommandPalette />
      {/* Jarvis's hands on the screen: routes ui.navigate broadcasts (open_window). */}
      {agentOn && <OsNavigator />}
      {/* Protocol chrome (content banner, study pill, all-ears chip) shows on every page. */}
      <ProtocolBar />
      {/* Jarvis full-screen has its own mic + face; hide the ambient orb/brief there. */}
      {agentOn && !onJarvis && <VoiceOrb />}
      {agentOn && !onJarvis && <MorningBrief />}
      <div className="ember-glow" aria-hidden="true" />
      <aside className="sidebar">
        <div className="brand">
          <SpiderLogo />
          <span className="brand-word">HQ V1</span>
        </div>
        <nav>
          <Link href="/" className={'nav-item' + (pathname === '/' ? ' active' : '')}>
            Today
          </Link>
          {visibleGroups(agentOn).map((g) => {
            const items = visibleItems(g.items, dev);
            if (!items.length) return null; // whole group hidden (all items dev-only)
            const isOpen = open.has(g.id);
            const holdsActive = items.some((i) => i.to === pathname);
            return (
              <div key={g.id} className="nav-group">
                <button
                  className={'nav-group-head' + (holdsActive ? ' holds-active' : '')}
                  onClick={() => toggleGroup(g.id)}
                  aria-expanded={isOpen}
                >
                  <span className={'chev' + (isOpen ? ' open' : '')}>▸</span>
                  {g.pin && <PinBadge className="pin" size={14} color={g.pin.color} kind={g.pin.kind} />}
                  {g.label}
                </button>
                {isOpen && items.map((n) => (
                  <Link
                    key={n.to}
                    href={n.to}
                    className={'nav-item sub' + (pathname === n.to ? ' active' : '')}
                  >
                    {n.label}
                  </Link>
                ))}
              </div>
            );
          })}
          <Link
            href="/settings"
            className={'nav-item nav-settings' + (pathname === '/settings' ? ' active' : '')}
          >
            Settings
          </Link>
        </nav>
        {/* Was `import pkg from '../../../package.json'`, which dragged the whole
            manifest into the client bundle. next.config.mjs exposes the version. */}
        <div className="sidebar-foot">local-first · v{process.env.HQ_VERSION}</div>
      </aside>
      <main className="main">
        <header className="topbar">
          {/* One-click jump to the Jarvis full-screen; hidden when already there. */}
          {agentOn && !onJarvis && (
            <Link href="/jarvis" className="jarvis-jump" title="Open Spidey">
              <SpideyEyes size={13} /> Spidey
            </Link>
          )}
          {/* Decorative center wordmark — the site's SPIDEY ◉◉ TRACKER plate. */}
          <div className="tracker-wordmark" aria-hidden="true">
            SPIDEY
            <span className="tw-dots"><i /><i /></span>
            TRACKER
          </div>
          <QuickAdd />
          <MiniPlayer />
          <FullscreenButton />
          <NotificationBell />
        </header>
        <div className="content">{children}</div>
      </main>
      {/* The radar web decoration, centered behind the corner voice button. */}
      <CornerWeb className="corner-web" size={110} />

      {/* Global autocomplete lists — attach via `list="dl-locations"` etc. */}
      <datalist id="dl-locations">
        {sug.locations.map((v) => <option key={v} value={v} />)}
      </datalist>
      <datalist id="dl-categories">
        {sug.categories.map((v) => <option key={v} value={v} />)}
      </datalist>
      <datalist id="dl-relationships">
        {sug.relationships.map((v) => <option key={v} value={v} />)}
      </datalist>
    </div>
  );
}
