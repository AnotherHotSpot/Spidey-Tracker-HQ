'use client';

// CONTACTS — the personal address book, living on the Spidey Map.
//
// This replaced the standalone /people tab in v0.127.0. That page carried a
// connections graph, an interactions timeline and per-group role/notes tabs;
// after a year of use it held 12 people, 0 logged interactions and 4 links, so
// the machinery was the reason nobody opened it. What people actually DID use
// were the groups. So: name, where they are, a line about them, and a group —
// with the group doubling as the pin colour on the map.
//
// Local data only. Nothing here goes through OsirisConsole's `fetchEndpoint`,
// so unlike every other panel it works before GO LIVE — the list is readable on
// the standby screen; only the pins need the map to be mounted.
import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Users, Search, Plus, MapPin, Crosshair, Trash2, Pencil, X } from 'lucide-react';
import { api } from '@/lib/api';
import { initials } from '@/lib/people';

export interface Contact {
  id: number;
  name: string;
  nickname?: string | null;
  location?: string | null;
  notes?: string | null;
  how_met?: string | null;
  tags?: string | null;
  phone?: string | null;
  email?: string | null;
  lat?: number | null;
  lng?: number | null;
  group_ids?: string | null; // comma-joined, from the people route's subquery
}

export interface ContactGroup {
  id: number;
  name: string;
  color?: string | null;
  member_count?: number;
}

interface ContactsPanelProps {
  contacts: Contact[];
  groups: ContactGroup[];
  reload: () => void;
  /** Fly the map to a pinned contact. */
  onLocate: (lat: number, lng: number) => void;
  /** Current map centre — what "PIN HERE" drops the pin on. Null before GO LIVE. */
  mapCenter: { lat: number; lng: number } | null;
}

// Group colours double as pin colours. A group with no colour set falls back to
// a stable one derived from its id, so the map never renders a pile of
// identically-coloured dots just because nobody picked colours.
const FALLBACK = ['#ff4655', '#3997bb', '#f2a63c', '#41d98c', '#b14aed', '#4ac6ed', '#e8e6e0'];
export const groupColor = (g?: ContactGroup | null) =>
  g?.color || (g ? FALLBACK[g.id % FALLBACK.length] : '#8b8b8b');

export const groupIdsOf = (c: Contact): number[] =>
  String(c.group_ids || '').split(',').filter(Boolean).map(Number);

/** Everything the search box looks through — not just the name. */
const blob = (c: Contact) =>
  [c.name, c.nickname, c.location, c.notes, c.how_met, c.tags].filter(Boolean).join(' ').toLowerCase();

const EMPTY_DRAFT = { name: '', location: '', notes: '', group_id: 0 };

export default function ContactsPanel({ contacts, groups, reload, onLocate, mapCenter }: ContactsPanelProps) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<number | null>(null);
  const [draft, setDraft] = useState<typeof EMPTY_DRAFT | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (draft) nameRef.current?.focus(); }, [draft]);

  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return contacts
      .filter((c) => (filter === null || groupIdsOf(c).includes(filter)) && (!s || blob(c).includes(s)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [contacts, q, filter]);

  const pinned = shown.filter((c) => c.lat != null && c.lng != null).length;

  // Every mutation funnels through here: one place to surface a failure and one
  // place that can't be double-fired by an impatient second click.
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try { await fn(); reload(); }
    catch (e: any) { setErr(e?.message || 'failed'); }
    finally { setBusy(false); }
  }

  function save() {
    const d = draft;
    if (!d?.name.trim()) return;
    run(async () => {
      const payload = {
        name: d.name.trim(),
        location: d.location.trim() || null,
        notes: d.notes.trim() || null,
      };
      const saved: Contact = editing
        ? await api.patch(`/people/${editing}`, payload)
        : await api.post('/people', payload);
      // Group membership is a separate resource, so it is a second call. Only
      // sent when the picker actually changed, to avoid a pointless 409-ish
      // re-add every time you edit someone's description.
      if (d.group_id && !groupIdsOf(saved as Contact).includes(d.group_id)) {
        await api.post(`/groups/${d.group_id}/members`, { person_id: saved.id });
      }
      setDraft(null);
      setEditing(null);
    });
  }

  function pinHere(c: Contact) {
    if (!mapCenter) return;
    run(() => api.patch(`/people/${c.id}`, { lat: mapCenter.lat, lng: mapCenter.lng }));
  }
  function unpin(c: Contact) {
    run(() => api.patch(`/people/${c.id}`, { lat: null, lng: null }));
  }
  function remove(c: Contact) {
    if (!confirm(`Delete ${c.name} from contacts? This removes their pin, notes and group memberships.`)) return;
    run(() => api.del(`/people/${c.id}`));
  }
  function beginEdit(c: Contact) {
    setEditing(c.id);
    setDraft({
      name: c.name,
      location: c.location || '',
      notes: c.notes || '',
      group_id: groupIdsOf(c)[0] || 0,
    });
  }

  return (
    <div className="glass-panel p-3 pointer-events-auto flex flex-col max-h-[70vh]">
      <div className="flex items-center gap-2 mb-2">
        <Users className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
        <span className="hud-text text-[12px] text-[var(--text-primary)]">CONTACTS</span>
        <span className="text-[8px] font-mono text-[var(--text-muted)] ml-auto">
          {pinned}/{shown.length} PINNED
        </span>
      </div>

      {/* Search */}
      <div className="relative mb-2">
        <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          placeholder="name, place, anything…"
          className="w-full bg-black/40 border border-[var(--border-primary)] rounded pl-7 pr-2 py-1.5 text-[10px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--gold-primary)]/60"
        />
      </div>

      {/* Group filter — same colours the pins use */}
      <div className="flex flex-wrap gap-1 mb-2">
        <button
          onClick={() => setFilter(null)}
          className="px-1.5 py-0.5 rounded text-[8px] font-mono tracking-wider border transition-colors"
          style={{
            borderColor: filter === null ? 'var(--gold-primary)' : 'var(--border-primary)',
            color: filter === null ? 'var(--gold-primary)' : 'var(--text-muted)',
            background: filter === null ? 'rgba(var(--gold-rgb),0.12)' : 'transparent',
          }}
        >ALL</button>
        {groups.map((g) => {
          const on = filter === g.id;
          const c = groupColor(g);
          return (
            <button
              key={g.id}
              onClick={() => setFilter(on ? null : g.id)}
              className="px-1.5 py-0.5 rounded text-[8px] font-mono tracking-wider border transition-colors uppercase"
              style={{ borderColor: on ? c : 'var(--border-primary)', color: on ? '#000' : c, background: on ? c : 'transparent' }}
            >{g.name}</button>
          );
        })}
      </div>

      {err && (
        <div className="mb-2 px-2 py-1 rounded border border-[#FF1744]/40 bg-[#FF1744]/10 text-[9px] font-mono text-[#FF1744]">
          {err}
        </div>
      )}

      {/* List */}
      <div className="flex-1 overflow-y-auto styled-scrollbar pr-1 space-y-1 min-h-0">
        {shown.length === 0 ? (
          <p className="text-[9px] font-mono text-[var(--text-muted)] px-1 py-2">
            {contacts.length === 0 ? 'No contacts yet — add your first below.' : 'No matches.'}
          </p>
        ) : shown.map((c) => {
          const g = byId.get(groupIdsOf(c)[0]);
          const col = groupColor(g);
          const isPinned = c.lat != null && c.lng != null;
          return (
            <div
              key={c.id}
              className="group/row px-2 py-1.5 rounded border-l-2 hover:bg-white/5 transition-colors"
              style={{ borderLeftColor: col }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="w-5 h-5 shrink-0 rounded-full grid place-items-center text-[8px] font-bold text-black"
                  style={{ background: col }}
                >{initials(c.name)}</span>
                <button
                  className="flex-1 min-w-0 text-left disabled:cursor-default"
                  disabled={!isPinned}
                  onClick={() => isPinned && onLocate(c.lat as number, c.lng as number)}
                  title={isPinned ? `Fly to ${c.name}` : `${c.name} has no pin yet`}
                >
                  <span className="block text-[10px] font-mono text-[var(--text-primary)] truncate">
                    {c.name}
                    {c.nickname ? <span className="text-[var(--text-muted)]"> “{c.nickname}”</span> : null}
                  </span>
                  {(c.location || g) && (
                    <span className="block text-[8px] font-mono text-[var(--text-muted)] truncate">
                      {c.location || ''}{c.location && g ? ' · ' : ''}{g ? g.name : ''}
                    </span>
                  )}
                </button>
                {/* Row actions — revealed on hover so 12 rows aren't 48 buttons */}
                <div className="flex items-center gap-0.5 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity">
                  {isPinned ? (
                    <button onClick={() => unpin(c)} disabled={busy} title="Remove pin"
                      className="p-1 rounded hover:bg-white/10 text-[var(--alert-green)]"><MapPin className="w-3 h-3" /></button>
                  ) : (
                    <button onClick={() => pinHere(c)} disabled={busy || !mapCenter}
                      title={mapCenter ? 'Pin at the current map centre' : 'Go live to place a pin'}
                      className="p-1 rounded hover:bg-white/10 text-[var(--text-muted)] disabled:opacity-30"><Crosshair className="w-3 h-3" /></button>
                  )}
                  <button onClick={() => beginEdit(c)} disabled={busy} title={`Edit ${c.name}`}
                    className="p-1 rounded hover:bg-white/10 text-[var(--text-muted)]"><Pencil className="w-3 h-3" /></button>
                  <button onClick={() => remove(c)} disabled={busy} title={`Delete ${c.name}`}
                    className="p-1 rounded hover:bg-white/10 text-[#FF1744]"><Trash2 className="w-3 h-3" /></button>
                </div>
              </div>
              {c.notes && (
                <p className="mt-1 ml-7 text-[8px] font-mono text-[var(--text-secondary)] leading-snug line-clamp-2">
                  {c.notes}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Add / edit */}
      <AnimatePresence initial={false}>
        {draft ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="mt-2 pt-2 border-t border-[var(--border-primary)] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[8px] font-mono text-[var(--text-muted)] tracking-widest">
                  {editing ? 'EDIT CONTACT' : 'NEW CONTACT'}
                </span>
                <button onClick={() => { setDraft(null); setEditing(null); }} className="p-0.5 text-[var(--text-muted)] hover:text-white">
                  <X className="w-3 h-3" />
                </button>
              </div>
              <input
                ref={nameRef}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setDraft(null); setEditing(null); } }}
                placeholder="Name"
                className="w-full bg-black/40 border border-[var(--border-primary)] rounded px-2 py-1.5 text-[10px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--gold-primary)]/60"
              />
              <input
                value={draft.location}
                onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setDraft(null); setEditing(null); } }}
                placeholder="Location — city, neighborhood…"
                className="w-full bg-black/40 border border-[var(--border-primary)] rounded px-2 py-1.5 text-[10px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--gold-primary)]/60"
              />
              <textarea
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                rows={2}
                placeholder="Who they are, how you know them…"
                className="w-full bg-black/40 border border-[var(--border-primary)] rounded px-2 py-1.5 text-[10px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--gold-primary)]/60 resize-none"
              />
              <select
                value={draft.group_id}
                onChange={(e) => setDraft({ ...draft, group_id: Number(e.target.value) })}
                className="w-full bg-black/40 border border-[var(--border-primary)] rounded px-2 py-1.5 text-[10px] font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]/60"
              >
                <option value={0}>No group</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <button
                onClick={save}
                disabled={busy || !draft.name.trim()}
                className="w-full py-1.5 rounded text-[9px] font-mono tracking-[0.15em] font-bold border border-[var(--gold-primary)]/50 bg-[rgba(var(--gold-rgb),0.14)] text-[var(--gold-primary)] disabled:opacity-40 hover:bg-[rgba(var(--gold-rgb),0.22)] transition-colors"
              >
                {busy ? 'SAVING…' : editing ? 'SAVE CHANGES' : 'ADD CONTACT'}
              </button>
              {!editing && (
                <p className="text-[8px] font-mono text-[var(--text-muted)] leading-snug">
                  Drop their pin after: centre the map on them (SEARCH flies to any city),
                  then hit the crosshair on their row.
                </p>
              )}
            </div>
          </motion.div>
        ) : (
          <button
            onClick={() => { setEditing(null); setDraft({ ...EMPTY_DRAFT }); }}
            className="mt-2 w-full py-1.5 rounded flex items-center justify-center gap-1.5 text-[9px] font-mono tracking-[0.15em] border border-[var(--border-primary)] text-[var(--text-secondary)] hover:border-[var(--gold-primary)]/50 hover:text-[var(--gold-primary)] transition-colors"
          >
            <Plus className="w-3 h-3" /> ADD CONTACT
          </button>
        )}
      </AnimatePresence>
    </div>
  );
}
