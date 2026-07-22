'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { avatarColor, initials } from '@/lib/people';

const H = 400;
const hasPos = (p) => p.pos_x != null && p.pos_y != null;

// Editable connections grid: drag nodes onto a grid and Save to persist the
// layout. In view mode, clicking a node navigates to that person.
export default function ConnectionsGraph({ person, connections, onSelect, onSaved }) {
  const wrapRef = useRef(null);
  const drag = useRef(null);
  const [w, setW] = useState(600);
  const [editing, setEditing] = useState(false);
  const [pos, setPos] = useState({});

  // Track container width for coordinate math + auto-layout.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // (Re)initialise positions from saved coords, else auto-place radially.
  useEffect(() => {
    const cx = w / 2, cy = H / 2, R = Math.max(90, Math.min(160, w / 2 - 90));
    const p = {};
    p[person.id] = hasPos(person) ? { x: person.pos_x, y: person.pos_y } : { x: cx, y: cy };
    connections.forEach((c, i) => {
      const ang = (i / Math.max(connections.length, 1)) * Math.PI * 2 - Math.PI / 2;
      p[c.person.id] = hasPos(c.person)
        ? { x: c.person.pos_x, y: c.person.pos_y }
        : { x: cx + R * Math.cos(ang), y: cy + R * Math.sin(ang) };
    });
    setPos(p);
  }, [person.id, connections.length, w]);

  useEffect(() => {
    function move(e) {
      if (!drag.current) return;
      const rect = wrapRef.current.getBoundingClientRect();
      let x = e.clientX - rect.left - drag.current.dx;
      let y = e.clientY - rect.top - drag.current.dy;
      x = Math.max(30, Math.min(w - 30, x));
      y = Math.max(30, Math.min(H - 30, y));
      setPos((prev) => ({ ...prev, [drag.current.id]: { x, y } }));
    }
    function up() { drag.current = null; }
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, [w]);

  function onDown(id, e) {
    if (!editing) return;
    e.preventDefault();
    const rect = wrapRef.current.getBoundingClientRect();
    const node = pos[id];
    drag.current = { id, dx: e.clientX - rect.left - node.x, dy: e.clientY - rect.top - node.y };
  }

  async function save() {
    const positions = Object.entries(pos).map(([id, p]) => ({ id: Number(id), x: Math.round(p.x), y: Math.round(p.y) }));
    await api.post('/people/positions', { positions });
    setEditing(false);
    onSaved && onSaved();
  }

  const nodes = [
    { id: person.id, name: person.name, center: true },
    ...connections.map((c) => ({ id: c.person.id, name: c.person.name, relationship: c.relationship })),
  ];

  if (connections.length === 0) {
    return <p className="empty" style={{ textAlign: 'center', padding: '24px 0' }}>No connections yet — link someone below.</p>;
  }

  return (
    <div>
      <div className="graph-toolbar">
        <span className="muted" style={{ fontSize: 12 }}>
          {editing ? 'Drag people to arrange, then save.' : 'Click a person to open them.'}
        </span>
        <span className="spacer" />
        {editing ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" onClick={save}>Save layout</Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>✎ Edit layout</Button>
        )}
      </div>

      <div className={'graph-canvas' + (editing ? ' editing' : '')} ref={wrapRef} style={{ height: H }}>
        <svg className="graph-edges" width={w} height={H}>
          {connections.map((c) => {
            const a = pos[person.id], b = pos[c.person.id];
            if (!a || !b) return null;
            return (
              <g key={c.connection_id}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="edge" />
                {c.relationship && (
                  <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4} className="edge-label">{c.relationship}</text>
                )}
              </g>
            );
          })}
        </svg>
        {nodes.map((nd) => {
          const p = pos[nd.id];
          if (!p) return null;
          return (
            <div
              key={nd.id}
              className={'gnode-html' + (nd.center ? ' center' : '') + (editing ? ' draggable' : '')}
              style={{ left: p.x, top: p.y, background: avatarColor(nd.name) }}
              onMouseDown={(e) => onDown(nd.id, e)}
              onClick={() => { if (!editing && !nd.center) onSelect(nd.id); }}
              title={nd.name}
            >
              <span className="gn-init">{initials(nd.name)}</span>
              <span className="gn-name">{nd.name.split(' ')[0]}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
