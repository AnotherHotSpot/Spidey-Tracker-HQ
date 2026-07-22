'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { avatarColor, initials } from '@/lib/people';

const H = 580;
const MINZ = 0.35;
const MAXZ = 3;

// --- group-bubble geometry ------------------------------------------
function centroid(pts) {
  const n = pts.length || 1;
  return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
}
function convexHull(points) {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}
function blobPath(pts) {
  const n = pts.length;
  if (n < 2) return '';
  let d = '';
  for (let i = 0; i < n; i++) {
    const cur = pts[i], next = pts[(i + 1) % n];
    const mx = (cur.x + next.x) / 2, my = (cur.y + next.y) / 2;
    if (i === 0) { const prev = pts[n - 1]; d += `M ${(prev.x + cur.x) / 2} ${(prev.y + cur.y) / 2} `; }
    d += `Q ${cur.x} ${cur.y} ${mx} ${my} `;
  }
  return d + 'Z';
}
// Returns an SVG shape enclosing member points, plus a label anchor.
function groupShape(memberPts, pad = 40) {
  if (memberPts.length === 0) return null;
  if (memberPts.length < 3) {
    const c = centroid(memberPts);
    const r = Math.max(...memberPts.map((p) => Math.hypot(p.x - c.x, p.y - c.y)), 0) + pad;
    return { circle: { cx: c.x, cy: c.y, r }, label: { x: c.x, y: c.y - r - 6 } };
  }
  const h = convexHull(memberPts);
  const c = centroid(h);
  const e = h.map((p) => { const dx = p.x - c.x, dy = p.y - c.y, dist = Math.hypot(dx, dy) || 1; return { x: p.x + (dx / dist) * pad, y: p.y + (dy / dist) * pad }; });
  const top = e.reduce((m, p) => (p.y < m.y ? p : m), e[0]);
  return { path: blobPath(e), label: { x: c.x, y: top.y - 6 } };
}

// --- pure layout builders (computed from fresh data, no closures) -----
function filterGraph(data, filterIds) {
  const nodes = data.nodes.filter((n) => !filterIds || filterIds.has(n.id));
  const visible = new Set(nodes.map((n) => n.id));
  const groups = (data.groups || [])
    .map((g) => ({ ...g, members: g.members.filter((id) => visible.has(id)) }))
    .filter((g) => g.members.length);
  return { nodes, groups };
}
function circleLayout(nodes, width) {
  const cx = width / 2, cy = H / 2, R = Math.max(120, Math.min(width, H) / 2 - 70);
  const p = {};
  nodes.forEach((n, i) => {
    if (n.pos_x != null && n.pos_y != null) p[n.id] = { x: n.pos_x, y: n.pos_y };
    else { const a = (i / Math.max(nodes.length, 1)) * Math.PI * 2 - Math.PI / 2; p[n.id] = { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) }; }
  });
  return p;
}
// Cluster members into their group; multi-group people sit at the average of
// their groups' centers so shared people bridge the bubbles.
function clusterLayout({ nodes, groups }, width) {
  const cx = width / 2, cy = H / 2;
  const G = groups.length;
  const ringR = G > 1 ? Math.max(150, Math.min(width, H) / 2 - 140) : 0;
  const centers = {};
  groups.forEach((g, gi) => { const a = (gi / Math.max(G, 1)) * Math.PI * 2 - Math.PI / 2; centers[g.id] = { x: cx + ringR * Math.cos(a), y: cy + ringR * Math.sin(a) }; });
  const personGroups = {};
  groups.forEach((g) => g.members.forEach((id) => { (personGroups[id] ||= []).push(g.id); }));
  const p = {};
  const counters = {};
  nodes.forEach((n) => {
    const gs = personGroups[n.id];
    if (!gs) return;
    let ax = 0, ay = 0;
    gs.forEach((gid) => { ax += centers[gid].x; ay += centers[gid].y; });
    ax /= gs.length; ay /= gs.length;
    const key = gs.join(',');
    const idx = (counters[key] = (counters[key] || 0) + 1) - 1;
    const rad = idx === 0 ? 0 : (gs.length > 1 ? 10 : 24) + idx * 9;
    p[n.id] = { x: ax + rad * Math.cos(idx * 2.399), y: ay + rad * Math.sin(idx * 2.399) };
  });
  nodes.filter((n) => !personGroups[n.id]).forEach((n, i) => { p[n.id] = { x: 60 + (i % 7) * 66, y: H - 44 }; });
  return p;
}
function autoLayout(data, filterIds, width) {
  const fg = filterGraph(data, filterIds);
  const anySaved = fg.nodes.some((n) => n.pos_x != null && n.pos_y != null);
  return !anySaved && fg.groups.length ? clusterLayout(fg, width) : circleLayout(fg.nodes, width);
}

// Force-directed (Fruchterman–Reingold-ish) auto-untangle: nodes repel, edges
// pull, everything cools toward a tidy spread.
function forceLayout(nodes, edges, width) {
  const ids = nodes.map((n) => n.id);
  const p = {};
  ids.forEach((id, i) => { const a = (i / Math.max(ids.length, 1)) * Math.PI * 2; p[id] = { x: width / 2 + 150 * Math.cos(a), y: H / 2 + 150 * Math.sin(a) }; });
  const links = edges.filter((e) => p[e.person_a] && p[e.person_b]);
  for (let iter = 0; iter < 300; iter++) {
    const disp = {};
    ids.forEach((id) => (disp[id] = { x: 0, y: 0 }));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = p[ids[i]], b = p[ids[j]];
        const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy) || 0.01;
        const rep = 4200 / (d * d);
        disp[ids[i]].x += (dx / d) * rep; disp[ids[i]].y += (dy / d) * rep;
        disp[ids[j]].x -= (dx / d) * rep; disp[ids[j]].y -= (dy / d) * rep;
      }
    }
    for (const e of links) {
      const a = p[e.person_a], b = p[e.person_b];
      const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy) || 0.01;
      const att = (d * d) / 9000;
      disp[e.person_a].x -= (dx / d) * att; disp[e.person_a].y -= (dy / d) * att;
      disp[e.person_b].x += (dx / d) * att; disp[e.person_b].y += (dy / d) * att;
    }
    const t = 9 * (1 - iter / 300);
    ids.forEach((id) => {
      const dd = disp[id], d = Math.hypot(dd.x, dd.y) || 0.01;
      p[id].x += (dd.x / d) * Math.min(d, t);
      p[id].y += (dd.y / d) * Math.min(d, t);
      p[id].x += (width / 2 - p[id].x) * 0.005;
      p[id].y += (H / 2 - p[id].y) * 0.005;
      p[id].x = Math.max(30, Math.min(width - 30, p[id].x));
      p[id].y = Math.max(30, Math.min(H - 30, p[id].y));
    });
  }
  return p;
}

export default function NetworkGraph({ filterIds, onSelect, refreshKey }) {
  const wrapRef = useRef(null);
  const [data, setData] = useState({ nodes: [], edges: [], groups: [] });
  const [pos, setPos] = useState({});
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [editing, setEditing] = useState(false);
  const [bubbles, setBubbles] = useState(true);
  const [saved, setSaved] = useState(false);

  // Mirror zoom/pan into refs so the (once-attached) wheel handler reads latest.
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const panRef = useRef(pan); panRef.current = pan;

  useEffect(() => { api.get('/people/graph').then(setData).catch(() => {}); }, [refreshKey]);

  const nodes = data.nodes.filter((n) => !filterIds || filterIds.has(n.id));
  const visible = new Set(nodes.map((n) => n.id));
  const edges = data.edges.filter((e) => visible.has(e.person_a) && visible.has(e.person_b));
  const groups = (data.groups || [])
    .map((g) => ({ ...g, members: g.members.filter((id) => visible.has(id)) }))
    .filter((g) => g.members.length);

  const cw = () => wrapRef.current?.clientWidth || 800;

  // Auto-layout on load / filter change: people grouped inside their bubbles,
  // then framed to fill the view.
  useEffect(() => {
    if (!data.nodes.length) return;
    const p = autoLayout(data, filterIds, cw());
    setPos(p);
    requestAnimationFrame(() => fitTo(p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, filterIds]);

  function clusterByGroup() {
    setPos(clusterLayout(filterGraph(data, filterIds), cw()));
    setEditing(true);
  }
  function untangle() {
    setPos(forceLayout(nodes, edges, cw()));
    setEditing(true);
  }
  function resetLayout() {
    setPos(autoLayout(data, filterIds, cw()));
  }

  // --- zoom / pan -----------------------------------------------------
  function applyZoom(nz, mx, my) {
    nz = Math.min(MAXZ, Math.max(MINZ, nz));
    const { x: px, y: py } = panRef.current;
    const z = zoomRef.current;
    const wx = (mx - px) / z, wy = (my - py) / z;
    setPan({ x: mx - wx * nz, y: my - wy * nz });
    setZoom(nz);
  }
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      applyZoom(zoomRef.current * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  function zoomBtn(factor) {
    const rect = wrapRef.current.getBoundingClientRect();
    applyZoom(zoomRef.current * factor, rect.width / 2, H / 2);
  }
  function fitTo(positions) {
    const vals = Object.values(positions);
    if (!vals.length || !wrapRef.current) return;
    const xs = vals.map((p) => p.x), ys = vals.map((p) => p.y);
    const minX = Math.min(...xs) - 80, maxX = Math.max(...xs) + 80, minY = Math.min(...ys) - 80, maxY = Math.max(...ys) + 80;
    const w = wrapRef.current.getBoundingClientRect().width || 800;
    const z = Math.min(w / (maxX - minX), H / (maxY - minY), MAXZ);
    setZoom(z);
    setPan({ x: -minX * z + (w - (maxX - minX) * z) / 2, y: -minY * z + (H - (maxY - minY) * z) / 2 });
  }
  const fit = () => fitTo(pos);

  function startNodeDrag(id, e) {
    e.stopPropagation();
    if (!editing) return;
    e.preventDefault();
    const rect = wrapRef.current.getBoundingClientRect();
    const z = zoom, px = pan.x, py = pan.y;
    const start = pos[id];
    const offx = (e.clientX - rect.left - px) / z - start.x;
    const offy = (e.clientY - rect.top - py) / z - start.y;
    const move = (ev) => {
      const x = (ev.clientX - rect.left - px) / z - offx;
      const y = (ev.clientY - rect.top - py) / z - offy;
      setPos((prev) => ({ ...prev, [id]: { x, y } }));
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function startPan(e) {
    const sx = e.clientX, sy = e.clientY, ox = pan.x, oy = pan.y;
    const move = (ev) => setPan({ x: ox + (ev.clientX - sx), y: oy + (ev.clientY - sy) });
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  async function save() {
    const positions = Object.entries(pos).map(([id, p]) => ({ id: Number(id), x: Math.round(p.x), y: Math.round(p.y) }));
    await api.post('/people/positions', { positions });
    setEditing(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  if (data.nodes.length === 0) {
    return <Card className="text-muted-foreground">No people yet — add someone to see the network.</Card>;
  }

  return (
    <Card>
      <div className="graph-toolbar">
        <CardTitleEmber style={{ margin: 0 }}>
          Network<span className="count count-neutral">{nodes.length}</span>
        </CardTitleEmber>
        <span className="muted" style={{ fontSize: 12 }}>
          {editing ? 'Drag people to arrange · scroll to zoom · drag empty space to pan' : `${edges.length} link${edges.length === 1 ? '' : 's'} · ${groups.length} group${groups.length === 1 ? '' : 's'} · scroll to zoom`}
        </span>
        <span className="spacer" />
        {saved && <span className="qa-toast">✓ Saved</span>}

        <div className="graph-zoom">
          <Button variant="ghost" size="sm" onClick={() => zoomBtn(1 / 1.2)} title="Zoom out">−</Button>
          <span className="zoom-pct">{Math.round(zoom * 100)}%</span>
          <Button variant="ghost" size="sm" onClick={() => zoomBtn(1.2)} title="Zoom in">+</Button>
          <Button variant="ghost" size="sm" onClick={fit} title="Fit to view">⤢</Button>
        </div>

        {/* Active state, ported from the old `.btn.on` rule. It had to move onto
            the component: that selector needed BOTH .btn and .on, and the
            converted Button no longer carries .btn — so the rule went dead and
            the toggle silently stopped showing it was on. */}
        {groups.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className={bubbles ? 'border-ember-hot bg-primary/10 text-ember' : undefined}
            onClick={() => setBubbles(!bubbles)}
            title="Toggle group bubbles"
          >
            ◯ Bubbles
          </Button>
        )}
        {groups.length > 0 && (
          <Button variant="ghost" size="sm" onClick={clusterByGroup} title="Arrange members by group">Cluster</Button>
        )}
        {edges.length > 0 && (
          <Button variant="ghost" size="sm" onClick={untangle} title="Auto-spread with a force layout">Untangle</Button>
        )}
        {editing ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => { setEditing(false); resetLayout(); }}>Cancel</Button>
            <Button size="sm" onClick={save}>Save layout</Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>✎ Arrange &amp; save</Button>
        )}
      </div>

      <div
        className="graph-canvas zoomable"
        ref={wrapRef}
        style={{ height: H }}
        onMouseDown={startPan}
      >
        <div className="graph-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
          <svg className="graph-edges" width="1000" height={H} style={{ overflow: 'visible' }}>
            {bubbles && groups.map((g) => {
              const memberPts = g.members.map((id) => pos[id]).filter(Boolean);
              const shape = groupShape(memberPts);
              if (!shape) return null;
              const color = g.color || 'var(--accent)';
              return (
                <g key={'g' + g.id} style={{ pointerEvents: 'none' }}>
                  {shape.circle
                    ? <circle cx={shape.circle.cx} cy={shape.circle.cy} r={shape.circle.r} className="grp-bubble" style={{ fill: color, fillOpacity: 0.12, stroke: color, strokeOpacity: 0.55 }} />
                    : <path d={shape.path} className="grp-bubble" style={{ fill: color, fillOpacity: 0.12, stroke: color, strokeOpacity: 0.55 }} />}
                  <text x={shape.label.x} y={shape.label.y} className="grp-label" style={{ fill: color }}>{g.name}</text>
                </g>
              );
            })}
            {edges.map((e) => {
              const a = pos[e.person_a], b = pos[e.person_b];
              if (!a || !b) return null;
              return (
                <g key={e.id}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="edge" />
                  {e.relationship && <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4} className="edge-label">{e.relationship}</text>}
                </g>
              );
            })}
          </svg>
          {nodes.map((n) => {
            const p = pos[n.id];
            if (!p) return null;
            return (
              <div
                key={n.id}
                className={'gnode-html' + (editing ? ' draggable' : '') + (n.degree === 0 ? ' isolated' : '')}
                style={{ left: p.x, top: p.y, background: avatarColor(n.name) }}
                onMouseDown={(e) => startNodeDrag(n.id, e)}
                onClick={(e) => { e.stopPropagation(); if (!editing) onSelect(n.id); }}
                title={n.name + (n.degree === 0 ? ' (no connections yet)' : '')}
              >
                <span className="gn-init">{initials(n.name)}</span>
                <span className="gn-name">{n.name.split(' ')[0]}</span>
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
