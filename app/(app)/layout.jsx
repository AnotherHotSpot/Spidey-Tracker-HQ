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
import MorningBrief from '@/components/os/MorningBrief';
import ProtocolBar from '@/components/os/ProtocolBar';
import OsNavigator from '@/components/os/OsNavigator';
import { api } from '@/lib/api';
import { devTabsOn } from '@/lib/devtabs';

// Nav is grouped so the sidebar stays scannable as HQ grows. Groups collapse;
// the group holding the current page opens automatically.
const NAV_GROUPS = [
  {
    id: 'schedule', label: 'Schedule',
    items: [
      { to: '/calendar', label: 'Calendar' },
      { to: '/classes', label: 'Classes' },
      { to: '/tasks', label: 'Tasks' },
    ],
  },
  {
    id: 'life', label: 'Life',
    items: [
      { to: '/people', label: 'People' },
      { to: '/map', label: 'Map' },
      { to: '/budget', label: 'Budget' },
      { to: '/habits', label: 'Habits' },
    ],
  },
  {
    id: 'progress', label: 'Progress',
    items: [
      { to: '/goals', label: 'Goals' },
      { to: '/insights', label: 'Insights' },
      { to: '/review', label: 'Weekly Review' },
      { to: '/resume', label: 'Resume' },
    ],
  },
  {
    id: 'os', label: 'OS',
    items: [
      { to: '/jarvis', label: '◆ Jarvis' },
      { to: '/os/fetchers', label: 'Jarvis Settings' },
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
    // OSIRIS lives in its own group rather than under Life or Media. It is not
    // a personal-life tab: /map is your own pins and /scanner is the
    // Broadcastify radio, both local and both untouched by this. OSIRIS is the
    // global OSINT console — different job, different group.
    id: 'intel', label: 'Intel',
    items: [
      { to: '/osiris', label: '◆ OSIRIS' },
    ],
  },
  {
    id: 'media', label: 'Media',
    items: [
      { to: '/scanner', label: 'Scanner' },
      { to: '/music', label: 'Music' },
    ],
  },
];

const groupFor = (path) =>
  NAV_GROUPS.find((g) => g.items.some((i) => i.to === path))?.id || null;

const visibleItems = (items, dev) => items.filter((i) => !i.dev || dev);

// The HQ flame — also mirrored in the favicon (app/layout.jsx).
function FlameLogo() {
  return (
    <svg className="brand-logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="hq-flame" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffbf47" />
          <stop offset="0.45" stopColor="#ff6a3a" />
          <stop offset="1" stopColor="#e2401f" />
        </linearGradient>
        <linearGradient id="hq-flame-core" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff3d6" />
          <stop offset="1" stopColor="#ffbf47" />
        </linearGradient>
      </defs>
      <path
        fill="url(#hq-flame)"
        d="M16 1.5c.9 5.6-1.8 8.6-4.6 11.7C8.9 16 7 18.6 7 22a9 9 0 0 0 18 0c0-3.4-1.9-6-4.4-8.8C17.8 10 15.1 7 16 1.5z"
      />
      <path
        fill="url(#hq-flame-core)"
        d="M16 13.5c.6 3-.9 4.6-2.4 6.2-1.2 1.3-2.1 2.6-2.1 4.3a4.5 4.5 0 0 0 9 0c0-1.7-.9-3-2.1-4.3-1.5-1.6-3-3.2-2.4-6.2z"
      />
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

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('hq_nav_open') || 'null');
      if (saved) setOpen(new Set(saved));
    } catch { /* keep the default */ }
    setDev(devTabsOn());
  }, []);

  // First run: until the setup wizard has been completed, the shell hands off
  // to /setup (which lives outside this layout — no sidebar until then).
  useEffect(() => {
    api.get('/os/setup').then((s) => {
      if (!s.complete) window.location.replace('/setup');
    }).catch(() => { /* server mid-boot — the next navigation retries */ });
  }, []);

  // React to the Settings toggle (same tab: custom event; other tabs: storage).
  useEffect(() => {
    const sync = () => setDev(devTabsOn());
    window.addEventListener('hq-devtabs', sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('hq-devtabs', sync); window.removeEventListener('storage', sync); };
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
      <Embers />
      <CommandPalette />
      {/* Jarvis's hands on the screen: routes ui.navigate broadcasts (open_window). */}
      <OsNavigator />
      {/* Protocol chrome (content banner, study pill, all-ears chip) shows on every page. */}
      <ProtocolBar />
      {/* Jarvis full-screen has its own mic + face; hide the ambient orb/brief there. */}
      {!onJarvis && <VoiceOrb />}
      {!onJarvis && <MorningBrief />}
      <div className="ember-glow" aria-hidden="true" />
      <aside className="sidebar">
        <div className="brand">
          <FlameLogo />
          <span className="brand-word">HQ</span>
        </div>
        <nav>
          <Link href="/" className={'nav-item' + (pathname === '/' ? ' active' : '')}>
            Today
          </Link>
          {NAV_GROUPS.map((g) => {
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
          {!onJarvis && (
            <Link href="/jarvis" className="jarvis-jump" title="Open Jarvis">
              <span className="jj-diamond">◆</span> Jarvis
            </Link>
          )}
          <QuickAdd />
          <MiniPlayer />
          <FullscreenButton />
          <NotificationBell />
        </header>
        <div className="content">{children}</div>
      </main>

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
