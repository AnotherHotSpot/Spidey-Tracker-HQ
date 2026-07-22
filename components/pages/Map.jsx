'use client';

import { useEffect, useRef, useState } from 'react';
import { CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { api } from '@/lib/api';

// Default view: the continental United States, top-down. Pin your own places
// (or drop a contact's home from the People bar) and the map is yours.
const US_CENTER = [39.8283, -98.5795];
const US_ZOOM = 4;
const TILES = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
const TILES_ATTR = '&copy; OpenStreetMap contributors &copy; CARTO';
const OSRM = 'https://router.project-osrm.org/route/v1/driving';

export const MARKER_CATS = {
  food:    { emoji: '🍕', label: 'Food',       color: '#ffbf47' },
  hotspot: { emoji: '🔥', label: 'Hotspot',    color: '#ff6a3a' },
  crime:   { emoji: '🚨', label: 'Crime',      color: '#ff5147' },
  gang:    { emoji: '🎯', label: 'Gang block', color: '#b14aed' },
  home:    { emoji: '🏠', label: 'Home',       color: '#4ac6ed' },
  other:   { emoji: '📍', label: 'Spot',       color: '#b28a7b' },
};

// Street/area color coding — user-editable; ids stay stable so existing
// shapes keep their label if you rename/recolor a category.
const DEFAULT_LINE_CATS = [
  { id: 'gang',  label: 'Gang block', color: '#b14aed' },
  { id: 'crime', label: 'High crime', color: '#ff5147' },
  { id: 'watch', label: 'Keep watch', color: '#f2a63c' },
  { id: 'food',  label: 'Food strip', color: '#ffbf47' },
  { id: 'safe',  label: 'Safe route', color: '#41d98c' },
];
const WIDTHS = [
  { w: 3, label: 'Thin' },
  { w: 5, label: 'Medium' },
  { w: 8, label: 'Thick' },
];

// Snap a chain of clicked points to the road network via OSRM.
async function snapToRoads(points) {
  const coords = points.map(([lat, lng]) => `${lng},${lat}`).join(';');
  const res = await fetch(`${OSRM}/${coords}?overview=full&geometries=geojson`);
  if (!res.ok) throw new Error('routing failed');
  const data = await res.json();
  const g = data.routes?.[0]?.geometry?.coordinates;
  if (!g?.length) throw new Error('no route');
  return g.map(([lng, lat]) => [lat, lng]);
}

const displayName = (it, lineCats) =>
  it.name ||
  (it.person_name ? `${it.person_name}'s place` : null) ||
  ((it.kind === 'line' || it.kind === 'area')
    ? lineCats.find((c) => c.id === it.category)?.label || (it.kind === 'area' ? 'Area' : 'Street line')
    : MARKER_CATS[it.category]?.label || 'Spot');

function pinIcon(it, selected) {
  const c = MARKER_CATS[it.category] || MARKER_CATS.other;
  return L.divIcon({
    className: 'map-pin-wrap',
    html: `<div class="map-pin${selected ? ' sel' : ''}" style="--pin:${it.color || c.color}"><span>${c.emoji}</span></div>`,
    iconSize: [34, 42],
    iconAnchor: [17, 40],
  });
}

export default function MapPage() {
  const [items, setItems] = useState([]);
  const [people, setPeople] = useState([]);
  const [selected, setSelected] = useState(null);
  const [armed, setArmed] = useState(null); // { category, personId } waiting for a map click
  const [drawing, setDrawing] = useState(null); // { catId, mode:'line'|'area', points }
  const [edit, setEdit] = useState(null); // local copy of the selected item
  const [busy, setBusy] = useState(false); // road-snapping in flight

  // Street/area settings bar
  const [lineCats, setLineCats] = useState(DEFAULT_LINE_CATS);
  const [drawStyle, setDrawStyle] = useState({ weight: 5, dash: false, snap: true, mode: 'line' });
  const [manage, setManage] = useState(false);
  const [newCat, setNewCat] = useState({ label: '', color: '#ff5147' });

  const shellRef = useRef(null);
  const mapRef = useRef(null);
  const groupRef = useRef(null);
  const tempRef = useRef(null);
  const clickRef = useRef(() => {});
  const stateRef = useRef({});
  const saveTimer = useRef(null);
  stateRef.current = { armed, drawing };

  function load() {
    api.get('/map').then(setItems).catch(() => {});
  }
  useEffect(() => {
    load();
    api.get('/people').then((p) => setPeople(p.map(({ id, name }) => ({ id, name })))).catch(() => {});
    api.get('/settings').then((s) => {
      try {
        const cats = JSON.parse(s.map_line_cats || 'null');
        if (Array.isArray(cats) && cats.length) setLineCats(cats);
      } catch { /* keep defaults */ }
    }).catch(() => {});
  }, []);

  function saveCats(next) {
    setLineCats(next);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api.patch('/settings', { map_line_cats: JSON.stringify(next) }).catch(() => {});
    }, 500);
  }

  // ---- map init (once) -------------------------------------------------
  useEffect(() => {
    const map = L.map(shellRef.current, { zoomControl: true }).setView(US_CENTER, US_ZOOM);
    L.tileLayer(TILES, { attribution: TILES_ATTR, maxZoom: 20, subdomains: 'abcd' }).addTo(map);
    groupRef.current = L.layerGroup().addTo(map);
    map.on('click', (e) => clickRef.current(e.latlng));
    mapRef.current = map;
    return () => map.remove();
  }, []);

  // ---- create ----------------------------------------------------------
  async function createMarker(category, latlng, personId = null) {
    const c = MARKER_CATS[category] || MARKER_CATS.other;
    const it = await api.post('/map', {
      kind: 'marker', category, lat: latlng.lat, lng: latlng.lng, color: c.color,
      person_id: personId || null,
    });
    setItems((x) => [...x, it]);
    setSelected(it.id);
  }
  async function finishShape() {
    const d = stateRef.current.drawing;
    const min = d?.mode === 'area' ? 3 : 2;
    if (!d || d.points.length < min) { setDrawing(null); return; }
    const cat = lineCats.find((c) => c.id === d.catId);
    let points = d.points;
    // Snap lines (not areas) to the road network when enabled.
    if (d.mode === 'line' && drawStyle.snap) {
      setBusy(true);
      try { points = await snapToRoads(d.points); }
      catch { /* routing unavailable — keep the hand-drawn points */ }
      setBusy(false);
    }
    const it = await api.post('/map', {
      kind: d.mode,
      category: d.catId,
      points,
      color: cat?.color || '#ff6a3a',
      weight: drawStyle.weight,
      dash: drawStyle.dash ? 1 : 0,
    });
    setItems((x) => [...x, it]);
    setDrawing(null);
    setSelected(it.id);
  }

  useEffect(() => {
    clickRef.current = (latlng) => {
      const { armed: a, drawing: d } = stateRef.current;
      if (d) {
        setDrawing((cur) => (cur ? { ...cur, points: [...cur.points, [latlng.lat, latlng.lng]] } : cur));
      } else if (a) {
        createMarker(a.category, latlng, a.personId);
        setArmed(null);
      } else {
        setSelected(null);
      }
    };
  }, []);

  // ---- temp shape while drawing ---------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tempRef.current) { tempRef.current.remove(); tempRef.current = null; }
    if (drawing && drawing.points.length) {
      const cat = lineCats.find((c) => c.id === drawing.catId);
      const color = cat?.color || '#ff6a3a';
      tempRef.current = drawing.mode === 'area'
        ? L.polygon(drawing.points, { color, weight: 2, fillColor: color, fillOpacity: 0.18, dashArray: '6 8' })
        : L.polyline(drawing.points, { color, weight: drawStyle.weight, dashArray: '6 8', opacity: 0.9 });
      tempRef.current.addTo(map);
    }
    map.getContainer().style.cursor = drawing || armed ? 'crosshair' : '';
  }, [drawing, armed, drawStyle, lineCats]);

  // ---- render items onto the map ---------------------------------------
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    // Removing a marker that is mid-drag can throw inside Leaflet's
    // finishDrag — never let that take down the whole page.
    try { group.clearLayers(); } catch { /* stale drag state; leftovers are replaced below */ }
    for (const it of items) {
      let layer;
      if (it.kind === 'marker') {
        layer = L.marker([it.lat, it.lng], { icon: pinIcon(it, it.id === selected), draggable: true })
          .on('dragend', async (e) => {
            const { lat, lng } = e.target.getLatLng();
            const upd = await api.patch(`/map/${it.id}`, { lat, lng });
            setItems((x) => x.map((m) => (m.id === it.id ? upd : m)));
          });
      } else if (it.kind === 'area') {
        layer = L.polygon(it.points || [], {
          color: it.color || '#ff6a3a',
          weight: (it.weight || 2) + (it.id === selected ? 2 : 0),
          fillColor: it.color || '#ff6a3a',
          fillOpacity: it.id === selected ? 0.3 : 0.18,
          dashArray: it.dash ? '8 10' : null,
        });
      } else {
        layer = L.polyline(it.points || [], {
          color: it.color || '#ff6a3a',
          weight: (it.weight || 5) + (it.id === selected ? 2 : 0),
          opacity: it.id === selected ? 1 : 0.8,
          dashArray: it.dash ? '8 10' : null,
        });
      }
      layer
        .on('click', (e) => { L.DomEvent.stopPropagation(e); setSelected(it.id); })
        .bindTooltip(displayName(it, lineCats), { direction: 'top', offset: [0, it.kind === 'marker' ? -38 : 0] });
      try { group.addLayer(layer); } catch { /* skip a bad layer rather than crash */ }
    }
  }, [items, selected, lineCats]);

  // Seed the editor whenever selection changes.
  useEffect(() => {
    const it = items.find((x) => x.id === selected);
    setEdit(it ? {
      name: it.name || '',
      notes: it.notes || '',
      category: it.category,
      person_id: it.person_id || '',
      color: it.color || '#ff6a3a',
      weight: it.weight || (it.kind === 'area' ? 2 : 5),
      dash: !!it.dash,
    } : null);
  }, [selected, items.length]);

  // ---- editor actions --------------------------------------------------
  const sel = items.find((x) => x.id === selected);
  const isShape = sel && (sel.kind === 'line' || sel.kind === 'area');
  async function saveEdit() {
    if (!sel) return;
    const patch = { name: edit.name, notes: edit.notes, category: edit.category, person_id: edit.person_id || null };
    if (sel.kind === 'marker') {
      patch.color = (MARKER_CATS[edit.category] || MARKER_CATS.other).color;
    } else {
      patch.color = edit.color;
      patch.weight = edit.weight;
      patch.dash = edit.dash ? 1 : 0;
    }
    const upd = await api.patch(`/map/${sel.id}`, patch);
    setItems((x) => x.map((m) => (m.id === sel.id ? upd : m)));
  }
  async function removeSel() {
    if (!sel) return;
    if (!confirm(`Delete "${displayName(sel, lineCats)}" from the map?`)) return;
    await api.del(`/map/${sel.id}`);
    setItems((x) => x.filter((m) => m.id !== sel.id));
    setSelected(null);
  }
  function flyTo(it) {
    setSelected(it.id);
    const map = mapRef.current;
    if (it.kind === 'marker') map.flyTo([it.lat, it.lng], Math.max(map.getZoom(), 16));
    else if (it.points?.length) map.flyToBounds(L.latLngBounds(it.points), { maxZoom: 17 });
  }

  // ---- legend management ------------------------------------------------
  function updateCat(id, field, value) {
    saveCats(lineCats.map((c) => (c.id === id ? { ...c, [field]: value } : c)));
  }
  function removeCat(id) {
    saveCats(lineCats.filter((c) => c.id !== id));
    if (drawing?.catId === id) setDrawing(null);
  }
  function addCat() {
    if (!newCat.label.trim()) return;
    saveCats([...lineCats, { id: 'c' + Date.now(), label: newCat.label.trim(), color: newCat.color }]);
    setNewCat({ label: '', color: '#ff5147' });
  }

  function pickColor(catId) {
    setArmed(null);
    setDrawing((cur) =>
      cur && cur.catId === catId && cur.mode === drawStyle.mode
        ? null
        : { catId, mode: drawStyle.mode, points: [] }
    );
  }

  // ---- drag & drop from the palette -------------------------------------
  function onDrop(e) {
    e.preventDefault();
    const cat = e.dataTransfer.getData('text/hq-cat');
    const person = e.dataTransfer.getData('text/hq-person');
    if (!mapRef.current) return;
    const latlng = mapRef.current.mouseEventToLatLng(e.nativeEvent);
    if (person) createMarker('home', latlng, Number(person));
    else if (cat) createMarker(cat, latlng);
  }

  const placedPeople = new Set(items.filter((i) => i.person_id).map((i) => i.person_id));

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Map</h1>
          <p className="page-sub">
            Drop icons &amp; people onto streets · trace roads in your own colors · shade whole areas · drag pins to move them
          </p>
        </div>
      </div>

      {/* Pin palette ---------------------------------------------------- */}
      <div className="map-toolbar">
        {Object.entries(MARKER_CATS).map(([k, c]) => (
          <button
            key={k}
            className={'map-chip' + (armed && !armed.personId && armed.category === k ? ' on' : '')}
            style={{ '--pin': c.color }}
            draggable
            onDragStart={(e) => e.dataTransfer.setData('text/hq-cat', k)}
            onClick={() => { setDrawing(null); setArmed(armed && !armed.personId && armed.category === k ? null : { category: k }); }}
            title="Drag onto the map, or click then click the map"
          >
            {c.emoji} {c.label}
          </button>
        ))}
      </div>

      {/* People bar ----------------------------------------------------- */}
      <div className="draw-bar">
        <span className="db-label">🏠 People</span>
        {people.length === 0 ? (
          <span className="note" style={{ margin: 0 }}>Add people in the People tab, then drop their homes here.</span>
        ) : (
          people.map((p) => (
            <button
              key={p.id}
              className={'map-chip' + (armed?.personId === p.id ? ' on' : '') + (placedPeople.has(p.id) ? ' placed' : '')}
              style={{ '--pin': MARKER_CATS.home.color }}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('text/hq-person', String(p.id))}
              onClick={() => { setDrawing(null); setArmed(armed?.personId === p.id ? null : { category: 'home', personId: p.id }); }}
              title={placedPeople.has(p.id) ? `${p.name} is on the map — drop again to add another spot` : `Drop ${p.name}'s home on the map`}
            >
              🏠 {p.name}{placedPeople.has(p.id) ? ' ✓' : ''}
            </button>
          ))
        )}
      </div>

      {/* Streets / areas bar -------------------------------------------- */}
      <div className="draw-bar">
        <span className="db-label">✏️ Draw</span>
        <span className="mode-switch">
          {[['line', '─ Streets'], ['area', '▧ Areas']].map(([m, lbl]) => (
            <button
              key={m}
              className={'mode-btn' + (drawStyle.mode === m ? ' on' : '')}
              onClick={() => { setDrawStyle((s) => ({ ...s, mode: m })); setDrawing(null); }}
            >
              {lbl}
            </button>
          ))}
        </span>
        {lineCats.map((c) => (
          <button
            key={c.id}
            className={'map-chip line' + (drawing?.catId === c.id ? ' on' : '')}
            style={{ '--pin': c.color }}
            onClick={() => pickColor(c.id)}
            title={drawStyle.mode === 'area' ? 'Click points around an area, then Finish' : 'Click along a street to trace it'}
          >
            <span className="line-swatch" style={{ background: c.color }} /> {c.label}
          </button>
        ))}
        <button className={'map-chip line' + (manage ? ' on' : '')} onClick={() => setManage(!manage)} title="Add, rename, recolor or remove colors">
          ⚙ Colors
        </button>
        <span className="map-sep" />
        <span className="db-opts">
          {WIDTHS.map((w) => (
            <button
              key={w.w}
              className={'width-btn' + (drawStyle.weight === w.w ? ' on' : '')}
              title={w.label + (drawStyle.mode === 'area' ? ' border' : '')}
              onClick={() => setDrawStyle((s) => ({ ...s, weight: w.w }))}
            >
              <span style={{ height: Math.max(2, w.w - 1) }} />
            </button>
          ))}
          <button
            className={'map-chip line' + (drawStyle.dash ? ' on' : '')}
            onClick={() => setDrawStyle((s) => ({ ...s, dash: !s.dash }))}
            title="Dashed outline"
          >
            ┄ Dashed
          </button>
          {drawStyle.mode === 'line' && (
            <button
              className={'map-chip line' + (drawStyle.snap ? ' on' : '')}
              onClick={() => setDrawStyle((s) => ({ ...s, snap: !s.snap }))}
              title="Snap the line to follow real roads between the points you click"
            >
              🛣 Lock to roads
            </button>
          )}
        </span>
        {drawing && (
          <span className="draw-actions">
            <span className="draw-hint">
              {busy
                ? 'Snapping to roads…'
                : drawing.points.length < (drawing.mode === 'area' ? 3 : 2)
                  ? (drawing.mode === 'area' ? 'Click around the area…' : 'Click along the street…')
                  : `${drawing.points.length} points`}
            </span>
            <Button size="sm" disabled={busy || drawing.points.length < (drawing.mode === 'area' ? 3 : 2)}
              onClick={finishShape}>
              ✓ Finish
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDrawing(null)}>Cancel</Button>
          </span>
        )}
      </div>

      {/* Legend manager --------------------------------------------------- */}
      {manage && (
        <div className="cat-manage">
          {lineCats.map((c) => (
            <div className="cm-row" key={c.id}>
              <input type="color" value={c.color} onChange={(e) => updateCat(c.id, 'color', e.target.value)} />
              <Input
                className="flex-1 min-w-0"
                value={c.label}
                onChange={(e) => updateCat(c.id, 'label', e.target.value)}
              />
              <Button variant="ghost" size="sm" title="Remove this color (existing shapes keep theirs)" onClick={() => removeCat(c.id)}>✕</Button>
            </div>
          ))}
          <div className="cm-row">
            <input type="color" value={newCat.color} onChange={(e) => setNewCat({ ...newCat, color: e.target.value })} />
            <Input
              className="flex-1 min-w-0"
              placeholder="New color — e.g. Shooting corridor"
              value={newCat.label}
              onChange={(e) => setNewCat({ ...newCat, label: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && addCat()}
            />
            <Button size="sm" onClick={addCat}>＋ Add</Button>
          </div>
          <p className="note" style={{ margin: '4px 0 0' }}>
            Your color code is saved with your data. Removing a color never deletes shapes already drawn with it.
          </p>
        </div>
      )}

      {/* Map + side panel ---------------------------------------------- */}
      <div className="map-shell">
        <div className="map-canvas" ref={shellRef} onDragOver={(e) => e.preventDefault()} onDrop={onDrop} />

        <aside className="map-side panel">
          {sel && edit ? (
            <div className="map-editor">
              <CardTitleEmber>
                {sel.kind === 'marker' ? (MARKER_CATS[sel.category] || MARKER_CATS.other).emoji
                  : sel.kind === 'area' ? '▧' : '─'} Edit
              </CardTitleEmber>
              <label className="field">
                <span>Name</span>
                <Input value={edit.name} placeholder={displayName(sel, lineCats)}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
              </label>
              <label className="field">
                <span>Type</span>
                <Select
                  value={edit.category}
                  onValueChange={(category) => {
                    const next = { ...edit, category };
                    if (isShape) {
                      const cat = lineCats.find((c) => c.id === category);
                      if (cat) next.color = cat.color;
                    }
                    setEdit(next);
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {sel.kind === 'marker'
                      ? Object.entries(MARKER_CATS).map(([k, c]) => <SelectItem key={k} value={k}>{c.label}</SelectItem>)
                      : lineCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}
                    {isShape && !lineCats.some((c) => c.id === edit.category) && (
                      <SelectItem value={edit.category}>(removed color)</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </label>
              {isShape && (
                <>
                  <label className="field">
                    <span>Color</span>
                    <input type="color" className="color-field" value={edit.color}
                      onChange={(e) => setEdit({ ...edit, color: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>{sel.kind === 'area' ? 'Border width' : 'Width'}</span>
                    <Select value={String(edit.weight)} onValueChange={(v) => setEdit({ ...edit, weight: Number(v) })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {WIDTHS.map((w) => <SelectItem key={w.w} value={String(w.w)}>{w.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="check-row">
                    <input type="checkbox" checked={edit.dash}
                      onChange={(e) => setEdit({ ...edit, dash: e.target.checked })} />
                    <span>Dashed outline</span>
                  </label>
                </>
              )}
              {sel.kind === 'marker' && (
                <label className="field">
                  <span>Person (links to People)</span>
                  <Select
                    value={edit.person_id ? String(edit.person_id) : '__none'}
                    onValueChange={(v) => setEdit({ ...edit, person_id: v === '__none' ? '' : v })}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">— nobody —</SelectItem>
                      {people.map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </label>
              )}
              <label className="field">
                <span>Notes</span>
                <Textarea rows={3} value={edit.notes}
                  onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
              </label>
              <div className="form-actions">
                <Button variant="destructive" size="sm" onClick={removeSel}>Delete</Button>
                <span className="spacer" />
                <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>Close</Button>
                <Button size="sm" onClick={saveEdit}>Save</Button>
              </div>
            </div>
          ) : (
            <>
              <CardTitleEmber>On the map · {items.length}</CardTitleEmber>
              {items.length === 0 && (
                <p className="empty">Nothing yet — drag a 🍕, a person, or draw an area to start.</p>
              )}
              <ul className="map-list">
                {items.map((it) => (
                  <li key={it.id} onClick={() => flyTo(it)}>
                    <span className="ml-dot" style={{ background: it.color || '#b28a7b' }} />
                    <span className="ml-name">
                      {it.kind === 'marker' ? (MARKER_CATS[it.category] || MARKER_CATS.other).emoji + ' '
                        : it.kind === 'area' ? '▧ ' : '─ '}
                      {displayName(it, lineCats)}
                    </span>
                    {it.person_name && <span className="ml-person">@{it.person_name}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>

      <p className="note" style={{ marginTop: 10 }}>
        Street tiles load from CARTO/OpenStreetMap, and “Lock to roads” routes through OSRM — both only while
        this page is open. Your pins, lines, areas, notes and color code stay in your local database.
      </p>
    </section>
  );
}
