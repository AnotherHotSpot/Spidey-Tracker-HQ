'use client';

import { useState } from 'react';
import { motion } from 'framer-motion';
import { Globe, MapPin } from 'lucide-react';

interface ViewPresetsProps {
  onNavigate: (lat: number, lng: number, zoom: number) => void;
  /** The map's live center+zoom, so SET can capture it. Null until the map reports. */
  currentView?: { lat: number; lng: number; zoom: number } | null;
}

// HQ addition — the cross-link to your personal /map tab. HOME ships pointing
// at the centroid of the continental US on purpose: this distribution must not
// assume where you live. Fly the map to your city and press SET; HOME is yours
// from then on (stored locally in this browser profile, never sent anywhere).
const DEFAULT_HOME = { lat: 39.8283, lng: -98.5795, zoom: 5 };
const HOME_KEY = 'osiris.home';

function loadHome(): { lat: number; lng: number; zoom: number } {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(HOME_KEY);
    if (!raw) return DEFAULT_HOME;
    const v = JSON.parse(raw);
    if (Number.isFinite(v?.lat) && Number.isFinite(v?.lng) && Number.isFinite(v?.zoom)) return v;
  } catch { /* fall through to default */ }
  return DEFAULT_HOME;
}

const PRESETS = [
  { label: 'GLOBAL', lat: 20, lng: 0, zoom: 2.5, icon: '🌍' },
  { label: 'EUROPE', lat: 48, lng: 10, zoom: 4, icon: '🇪🇺' },
  { label: 'MIDDLE EAST', lat: 30, lng: 45, zoom: 4.5, icon: '🔥', hot: true },
  { label: 'EAST ASIA', lat: 35, lng: 120, zoom: 4, icon: '🌏' },
  { label: 'AMERICAS', lat: 25, lng: -90, zoom: 3, icon: '🌎' },
  { label: 'UKRAINE', lat: 49, lng: 32, zoom: 6, icon: '⚔️', hot: true },
  { label: 'AFRICA', lat: 5, lng: 20, zoom: 3.5, icon: '🌍' },
  { label: 'S.E. ASIA', lat: 10, lng: 110, zoom: 4.5, icon: '🌏' },
  { label: 'ARCTIC', lat: 75, lng: 0, zoom: 3.5, icon: '❄️' },
  { label: 'INDIA', lat: 22, lng: 78, zoom: 4.5, icon: '🇮🇳' },
  { label: 'AUSTRALIA', lat: -25, lng: 134, zoom: 4, icon: '🇦🇺' },
  { label: 'SUDAN', lat: 15, lng: 30, zoom: 5.5, icon: '⚠️', hot: true },
];

export default function ViewPresets({ onNavigate, currentView = null }: ViewPresetsProps) {
  const [home, setHome] = useState(loadHome);
  const [justSet, setJustSet] = useState(false);
  const homeIsCustom = home.lat !== DEFAULT_HOME.lat || home.lng !== DEFAULT_HOME.lng;

  const saveHome = () => {
    if (!currentView) return;
    const v = { lat: currentView.lat, lng: currentView.lng, zoom: currentView.zoom };
    try { window.localStorage.setItem(HOME_KEY, JSON.stringify(v)); } catch { /* private mode */ }
    setHome(v);
    setJustSet(true);
    setTimeout(() => setJustSet(false), 1600);
  };

  const resetHome = () => {
    try { window.localStorage.removeItem(HOME_KEY); } catch { /* private mode */ }
    setHome(DEFAULT_HOME);
  };

  return (
    <motion.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: 0.7, duration: 0.6 }}
      className="glass-panel p-2.5 pointer-events-auto"
    >
      <div className="flex items-center gap-2 mb-2">
        <Globe className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
        <span className="hud-text text-[12px] text-[var(--text-primary)] tracking-widest">REGION PRESETS</span>
        <span className="gotham-tag gotham-tag--critical" style={{ fontSize: '7px', padding: '1px 4px', marginLeft: 'auto' }}>
          {PRESETS.filter(p => (p as any).hot).length} HOT
        </span>
      </div>

      {/* HOME gets its own row: the jump button plus the SET control that
          captures the current map view (right-click SET to reset). */}
      <div className="flex items-center gap-1 mb-1">
        <button
          onClick={() => onNavigate(home.lat, home.lng, home.zoom)}
          title={homeIsCustom ? `Your saved spot (${home.lat.toFixed(3)}, ${home.lng.toFixed(3)})` : 'Not set yet — fly the map anywhere and press SET'}
          className="flex flex-1 items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-mono tracking-wider border border-transparent text-[var(--text-muted)] hover:border-[var(--border-primary)] hover:text-[var(--gold-primary)] hover:bg-[var(--hover-accent)] transition-all hover:scale-[1.02] active:scale-[0.98]"
        >
          <span className="text-[11px] flex-shrink-0">🏠</span>
          <span>HOME</span>
          {homeIsCustom && <span className="w-1.5 h-1.5 rounded-full bg-[var(--gold-primary)] ml-auto flex-shrink-0" />}
        </button>
        <button
          onClick={saveHome}
          onContextMenu={(e) => { e.preventDefault(); resetHome(); }}
          disabled={!currentView}
          title="Save the map's current position as HOME (right-click to reset)"
          className="flex items-center gap-1 px-1.5 py-1.5 rounded text-[9px] font-mono tracking-wider border border-[var(--border-primary)] text-[var(--text-muted)] hover:text-[var(--gold-primary)] hover:bg-[var(--hover-accent)] transition-all disabled:opacity-40 disabled:cursor-default"
        >
          <MapPin className="w-3 h-3" />
          {justSet ? 'SAVED' : 'SET'}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1">
        {PRESETS.map(p => (
          <button
            key={p.label}
            onClick={() => onNavigate(p.lat, p.lng, p.zoom)}
            className={`flex items-center gap-1.5 px-2 py-1.5 rounded text-[10px] font-mono tracking-wider border border-transparent hover:border-[var(--border-primary)] hover:text-[var(--gold-primary)] transition-all hover:scale-[1.02] active:scale-[0.98] ${(p as any).hot ? 'text-[var(--alert-red)] hover:border-[var(--alert-red)]/30 hover:bg-[var(--alert-red)]/5' : 'text-[var(--text-muted)] hover:bg-[var(--hover-accent)]'}`}
          >
            <span className="text-[11px] flex-shrink-0">{p.icon}</span>
            <span>{p.label}</span>
            {(p as any).hot && <span className="w-1.5 h-1.5 rounded-full bg-[var(--alert-red)] animate-osiris-pulse ml-auto flex-shrink-0" />}
          </button>
        ))}
      </div>
    </motion.div>
  );
}
