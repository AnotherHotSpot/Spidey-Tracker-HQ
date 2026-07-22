'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardTitleEmber } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/lib/api';
import Modal from '@/components/Modal';
import PersonForm from '@/components/PersonForm';
import GroupForm from '@/components/GroupForm';
import ConnectionsGraph from '@/components/ConnectionsGraph';
import PersonPicker from '@/components/PersonPicker';
import NetworkGraph from '@/components/NetworkGraph';
import { avatarColor, initials, splitList } from '@/lib/people';
import { today } from '@/lib/format';

const RELATIONSHIPS = ['friend', 'close friend', 'family', 'partner', 'coworker', 'classmate', 'acquaintance', 'mentor'];
const KINDS = ['note', 'said', 'met', 'call', 'message'];

export default function People() {
  const [people, setPeople] = useState([]);
  const [groups, setGroups] = useState([]);
  const [groupFilter, setGroupFilter] = useState(null);
  const [filterIds, setFilterIds] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('bio');
  const [editingPerson, setEditingPerson] = useState(null);
  const [editingGroup, setEditingGroup] = useState(null);
  const [mode, setMode] = useState('list'); // 'list' | 'network'

  const loadPeople = (sel) => api.get('/people').then((list) => {
    setPeople(list);
    if (sel) setSelectedId(sel);
    else setSelectedId((cur) => cur ?? (list[0]?.id ?? null));
  });
  const loadGroups = () => api.get('/groups').then(setGroups);
  const loadDetail = () => {
    if (selectedId) api.get(`/people/${selectedId}`).then(setDetail).catch(() => setDetail(null));
    else setDetail(null);
  };

  useEffect(() => { loadPeople(); loadGroups(); }, []);
  useEffect(loadDetail, [selectedId]);
  useEffect(() => { setTab('bio'); }, [selectedId]);
  useEffect(() => {
    if (!groupFilter) { setFilterIds(null); return; }
    api.get(`/groups/${groupFilter}`).then((d) => setFilterIds(new Set(d.members.map((m) => m.id))));
  }, [groupFilter]);

  const displayed = useMemo(() => {
    const s = q.trim().toLowerCase();
    return people.filter((p) =>
      (!filterIds || filterIds.has(p.id)) &&
      (!s || (p.name + ' ' + (p.nickname || '') + ' ' + (p.tags || '')).toLowerCase().includes(s))
    );
  }, [people, q, filterIds]);

  const reload = () => { loadDetail(); loadPeople(); loadGroups(); };

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">People</h1>
          <p className="page-sub">{people.length} people · {groups.length} groups</p>
        </div>
        <div className="att-actions">
          <div className="view-switch">
            <button className={'vs-btn' + (mode === 'list' ? ' on' : '')} onClick={() => setMode('list')}>List</button>
            <button className={'vs-btn' + (mode === 'network' ? ' on' : '')} onClick={() => setMode('network')}>Network</button>
            <button className={'vs-btn' + (mode === 'timeline' ? ' on' : '')} onClick={() => setMode('timeline')}>Timeline</button>
          </div>
          <Button onClick={() => setEditingPerson('new')}>＋ Add person</Button>
        </div>
      </div>

      {mode === 'network' ? (
        <NetworkGraph
          filterIds={filterIds}
          onSelect={(id) => { setSelectedId(id); setMode('list'); }}
          refreshKey={people.length}
        />
      ) : mode === 'timeline' ? (
        <PeopleTimeline onSelect={(id) => { setSelectedId(id); setMode('list'); }} />
      ) : (
      <div className="people-page">
        <aside className="people-list panel">
          <div className="group-pills">
            <button className={'gp' + (groupFilter === null ? ' on' : '')} onClick={() => setGroupFilter(null)}>All</button>
            {groups.map((g) => (
              <button
                key={g.id}
                className={'gp' + (groupFilter === g.id ? ' on' : '')}
                style={groupFilter === g.id ? { background: g.color || 'var(--accent)', borderColor: 'transparent', color: '#fff' } : { borderColor: g.color || 'var(--border)' }}
                onClick={() => setGroupFilter(g.id)}
              >
                {g.name} <span className="gp-n">{g.member_count}</span>
              </button>
            ))}
            <button className="gp gp-add" onClick={() => setEditingGroup('new')}>＋ group</button>
          </div>

          <Input className="mb-2.5" placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} />

          {displayed.length === 0 ? (
            <p className="empty" style={{ padding: '8px 4px' }}>
              {people.length === 0 ? 'No people yet — add your first.' : 'No matches.'}
            </p>
          ) : (
            <ul className="pl-list">
              {displayed.map((p) => (
                <li key={p.id} className={'pl-item' + (p.id === selectedId ? ' active' : '')} onClick={() => setSelectedId(p.id)}>
                  <span className="avatar" style={{ background: avatarColor(p.name) }}>{initials(p.name)}</span>
                  <span className="pl-main">
                    <span className="pl-name">{p.name}</span>
                    <span className="pl-sub">{p.connection_count} link{p.connection_count === 1 ? '' : 's'} · {p.note_count} note{p.note_count === 1 ? '' : 's'}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <div className="people-detail">
          {!detail ? (
            <Card className="text-muted-foreground">{people.length === 0 ? 'Add a person to get started.' : 'Select someone from the list.'}</Card>
          ) : (
            <PersonDetail
              key={detail.person.id}
              detail={detail}
              people={people}
              groups={groups}
              tab={tab}
              setTab={setTab}
              onSelect={setSelectedId}
              onEditPerson={() => setEditingPerson(detail.person)}
              onNewGroup={() => setEditingGroup('new')}
              onEditGroup={(g) => setEditingGroup(g)}
              reload={reload}
            />
          )}
        </div>
      </div>
      )}

      {editingPerson && (
        <Modal title={editingPerson === 'new' ? 'Add person' : 'Edit person'} onClose={() => setEditingPerson(null)} wide>
          <PersonForm
            person={editingPerson === 'new' ? null : editingPerson}
            onSaved={(saved) => { setEditingPerson(null); loadPeople(saved.id); if (saved.id === selectedId) loadDetail(); }}
            onDeleted={() => { setEditingPerson(null); setSelectedId(null); setDetail(null); loadPeople(); }}
            onClose={() => setEditingPerson(null)}
          />
        </Modal>
      )}

      {editingGroup && (
        <Modal title={editingGroup === 'new' ? 'New group' : 'Edit group'} onClose={() => setEditingGroup(null)}>
          <GroupForm
            group={editingGroup === 'new' ? null : editingGroup}
            onSaved={() => { setEditingGroup(null); loadGroups(); loadDetail(); }}
            onDeleted={() => { setEditingGroup(null); setGroupFilter(null); loadGroups(); loadDetail(); }}
            onClose={() => setEditingGroup(null)}
          />
        </Modal>
      )}
    </section>
  );
}

function PersonDetail({ detail, people, groups, tab, setTab, onSelect, onEditPerson, onNewGroup, onEditGroup, reload }) {
  const { person, connections, interactions, groups: memberships } = detail;
  const traits = splitList(person.traits);
  const tags = splitList(person.tags);
  const notInGroups = groups.filter((g) => !memberships.some((m) => m.group_id === g.id));

  async function addToGroup(v) {
    if (v === 'new') return onNewGroup();
    await api.post(`/groups/${v}/members`, { person_id: person.id });
    reload();
    setTab(Number(v));
  }

  return (
    <>
      {/* Header */}
      <Card className="person-head">
        <span className="avatar big" style={{ background: avatarColor(person.name) }}>{initials(person.name)}</span>
        <div className="person-id">
          <h2 className="person-name">
            {person.name}
            {person.nickname && <span className="person-nick">“{person.nickname}”</span>}
          </h2>
          <div className="person-meta">
            {person.how_met && <span>🤝 {person.how_met}</span>}
            {person.birthday && <span>🎂 {person.birthday}</span>}
            {person.location && <span>📍 {person.location}</span>}
            {person.phone && <span>📞 {person.phone}</span>}
            {person.email && <span>✉️ {person.email}</span>}
          </div>
          {(tags.length > 0 || traits.length > 0) && (
            <div className="tag-row">
              {tags.map((t) => <span key={t} className="ptag">{t}</span>)}
              {traits.map((t) => <span key={t} className="trait-chip">{t}</span>)}
            </div>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={onEditPerson}>Edit</Button>
      </Card>

      {/* Tabs */}
      <div className="ptab-bar">
        <button className={'ptab' + (tab === 'bio' ? ' on' : '')} onClick={() => setTab('bio')}>Bio</button>
        {memberships.map((m) => (
          <button
            key={m.group_id}
            className={'ptab' + (tab === m.group_id ? ' on' : '')}
            style={tab === m.group_id ? { borderBottomColor: m.color || 'var(--accent)' } : undefined}
            onClick={() => setTab(m.group_id)}
          >
            <span className="ptab-dot" style={{ background: m.color || 'var(--muted)' }} />{m.name}
          </button>
        ))}
        <Select value="" onValueChange={(v) => v && addToGroup(v)}>
          <SelectTrigger className="w-fit ml-auto text-[12px] text-muted-foreground">
            <SelectValue placeholder="＋ Group…" />
          </SelectTrigger>
          <SelectContent>
            {notInGroups.map((g) => <SelectItem key={g.id} value={String(g.id)}>{g.name}</SelectItem>)}
            <SelectItem value="new">＋ New group…</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {tab === 'bio' ? (
        <BioTab person={person} connections={connections} interactions={interactions} people={people} onSelect={onSelect} reload={reload} />
      ) : (
        <GroupTab
          groupId={tab}
          person={person}
          membership={memberships.find((m) => m.group_id === tab)}
          onSelect={onSelect}
          onEditGroup={onEditGroup}
          reload={reload}
        />
      )}
    </>
  );
}

function BioTab({ person, connections, interactions, people, onSelect, reload }) {
  const [other, setOther] = useState('');
  const [rel, setRel] = useState('friend');
  const [note, setNote] = useState({ body: '', kind: 'note', date: today() });
  const connectedIds = new Set(connections.map((c) => c.person.id));
  const addable = people.filter((p) => p.id !== person.id && !connectedIds.has(p.id));

  async function addConnection() {
    if (!other) return;
    await api.post(`/people/${person.id}/connections`, { other_id: Number(other), relationship: rel });
    setOther(''); reload();
  }
  async function removeConnection(cid) { await api.del(`/people/connections/${cid}`); reload(); }
  async function addNote() {
    if (!note.body.trim()) return;
    await api.post(`/people/${person.id}/interactions`, note);
    setNote({ body: '', kind: 'note', date: today() }); reload();
  }
  async function delNote(id) { await api.del(`/people/interactions/${id}`); reload(); }

  return (
    <>
      {person.notes && <Card><CardTitleEmber>Bio</CardTitleEmber><p className="person-notes">{person.notes}</p></Card>}

      <Card>
        <CardTitleEmber>Connections<span className="count count-neutral">{connections.length}</span></CardTitleEmber>
        <ConnectionsGraph person={person} connections={connections} onSelect={onSelect} onSaved={reload} />
        <div className="conn-list">
          {connections.map((c) => (
            <div key={c.connection_id} className="conn-row">
              <span className="avatar sm clickable" style={{ background: avatarColor(c.person.name) }} onClick={() => onSelect(c.person.id)}>{initials(c.person.name)}</span>
              <span className="conn-main clickable" onClick={() => onSelect(c.person.id)}>
                <b>{c.person.name}</b>{c.relationship && <span className="rel-badge">{c.relationship}</span>}
              </span>
              <Button variant="ghost" size="sm" onClick={() => removeConnection(c.connection_id)}>✕</Button>
            </div>
          ))}
        </div>
        {addable.length > 0 ? (
          <div className="conn-add">
            <PersonPicker people={addable} value={other} onChange={setOther} placeholder="Search a person to connect…" />
            <Input className="flex-1 min-w-0" list="rel-list" value={rel} onChange={(e) => setRel(e.target.value)} placeholder="relationship" />
            <Button size="sm" onClick={addConnection}>Link</Button>
            <datalist id="rel-list">{RELATIONSHIPS.map((r) => <option key={r} value={r} />)}</datalist>
          </div>
        ) : <p className="note">Add more people to link connections.</p>}
      </Card>

      <Card>
        <CardTitleEmber>Notes & conversations<span className="count count-neutral">{interactions.length}</span></CardTitleEmber>
        <div className="note-add">
          <Textarea rows={2} className="flex-1 min-w-0" placeholder="What did you talk about / say / want to remember?" value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} />
          <div className="note-add-meta">
            <Select value={note.kind} onValueChange={(v) => setNote({ ...note, kind: v })}>
              <SelectTrigger className="flex-1 min-w-0"><SelectValue /></SelectTrigger>
              <SelectContent>{KINDS.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}</SelectContent>
            </Select>
            <Input type="date" className="flex-1 min-w-0" value={note.date} onChange={(e) => setNote({ ...note, date: e.target.value })} />
            <Button size="sm" onClick={addNote}>Log it</Button>
          </div>
        </div>
        {interactions.length === 0 ? <p className="empty">No notes yet. Log your first conversation above.</p> : (
          <ul className="timeline">
            {interactions.map((it) => (
              <li key={it.id} className="tl-item">
                <span className={'tl-kind kind-' + it.kind}>{it.kind}</span>
                <span className="tl-body">{it.body}<span className="tl-date">{it.date || (it.created_at || '').slice(0, 10)}</span></span>
                <Button variant="ghost" size="sm" onClick={() => delNote(it.id)}>✕</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function GroupTab({ groupId, person, membership, onSelect, onEditGroup, reload }) {
  const [group, setGroup] = useState(null);
  const [members, setMembers] = useState([]);
  const [role, setRole] = useState(membership?.group_role || '');
  const [notes, setNotes] = useState(membership?.group_notes || '');
  const [saved, setSaved] = useState(false);

  function load() { api.get(`/groups/${groupId}`).then((d) => { setGroup(d.group); setMembers(d.members); }); }
  useEffect(load, [groupId]);
  useEffect(() => { setRole(membership?.group_role || ''); setNotes(membership?.group_notes || ''); }, [membership, groupId]);

  async function save() {
    await api.patch(`/groups/${groupId}/members/${person.id}`, { group_role: role, group_notes: notes });
    setSaved(true); setTimeout(() => setSaved(false), 1500); reload();
  }
  async function leave() {
    if (!confirm(`Remove ${person.name} from ${group?.name}?`)) return;
    await api.del(`/groups/${groupId}/members/${person.id}`); reload();
  }

  if (!group) return <Card className="text-muted-foreground">Loading group…</Card>;
  return (
    <>
      <Card>
        <div className="group-tab-head">
          <div>
            <CardTitleEmber style={{ margin: 0 }}><span className="ptab-dot" style={{ background: group.color || 'var(--muted)' }} />{group.name}</CardTitleEmber>
            {group.description && <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>{group.description}</p>}
          </div>
          <div className="att-actions">
            <Button variant="ghost" size="sm" onClick={() => onEditGroup(group)}>Edit group</Button>
            <Button variant="destructive" size="sm" onClick={leave}>Remove</Button>
          </div>
        </div>

        <p className="note" style={{ marginTop: 14 }}>
          {person.name}'s info within <b>{group.name}</b> — separate from their personal bio.
        </p>
        <div className="form" style={{ marginTop: 8 }}>
          <label className="field">
            <span>Role in this group</span>
            <Input value={role} onChange={(e) => setRole(e.target.value)} placeholder="e.g. my manager · gym buddy · study partner" />
          </label>
          <label className="field">
            <span>Group-specific notes</span>
            <Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={`How ${person.name.split(' ')[0]} shows up in this group, dynamics, what you can say here…`} />
          </label>
          <div className="form-actions">
            {saved && <span className="qa-toast">✓ Saved</span>}
            <span className="spacer" />
            <Button onClick={save}>Save {group.name} info</Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardTitleEmber>Others in {group.name}<span className="count count-neutral">{Math.max(members.length - 1, 0)}</span></CardTitleEmber>
        <div className="conn-list">
          {members.filter((m) => m.id !== person.id).map((m) => (
            <div key={m.id} className="conn-row clickable" onClick={() => onSelect(m.id)}>
              <span className="avatar sm" style={{ background: avatarColor(m.name) }}>{initials(m.name)}</span>
              <span className="conn-main"><b>{m.name}</b>{m.group_role && <span className="rel-badge">{m.group_role}</span>}</span>
            </div>
          ))}
          {members.length <= 1 && <p className="empty">No one else in this group yet.</p>}
        </div>
      </Card>
    </>
  );
}

function PeopleTimeline({ onSelect }) {
  const [items, setItems] = useState(null);
  useEffect(() => { api.get('/people/interactions').then(setItems).catch(() => setItems([])); }, []);
  if (!items) return <Card className="text-muted-foreground">Loading…</Card>;
  return (
    <Card>
      <CardTitleEmber>Everything you've logged<span className="count count-neutral">{items.length}</span></CardTitleEmber>
      {items.length === 0 ? (
        <p className="empty">No conversations logged yet. Open someone and log a note.</p>
      ) : (
        <ul className="timeline">
          {items.map((it) => (
            <li key={it.id} className="tl-item">
              <span className={'tl-kind kind-' + it.kind}>{it.kind}</span>
              <span className="tl-body">
                <b className="clickable" onClick={() => onSelect(it.person_id)} style={{ cursor: 'pointer' }}>{it.person_name}</b>
                {' — '}{it.body}
                <span className="tl-date">{it.date || (it.created_at || '').slice(0, 10)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
