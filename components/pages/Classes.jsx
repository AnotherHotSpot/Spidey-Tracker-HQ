'use client';

import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useRouter, useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import Modal from '@/components/Modal';
import ClassForm from '@/components/ClassForm';
import { fmtTime } from '@/lib/format';

const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function DayPills({ days }) {
  const set = new Set((days || '').split(',').filter(Boolean));
  return (
    <div className="pills">
      {DAY_ORDER.map((d) => (
        <span key={d} className={'pill' + (set.has(d) ? ' on' : '')}>
          {d[0]}
        </span>
      ))}
    </div>
  );
}

export default function Classes() {
  const [classes, setClasses] = useState(null);
  const [editing, setEditing] = useState(null); // class object or 'new'
  const [error, setError] = useState(null);
  // Next's useSearchParams is read-only (react-router's returned a
  // [params, setParams] pair), so clearing the param goes through the router.
  const params = useSearchParams();
  const router = useRouter();

  function load() {
    api.get('/classes').then(setClasses).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  // Opened from a quick-action (?add=1): jump straight into "add class".
  useEffect(() => {
    if (params.get('add') === '1') {
      setEditing('new');
      // replace, not push: the quick-action shouldn't leave a back-button trap.
      router.replace('/classes', { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => setEditing(null);
  const saved = () => {
    close();
    load();
  };

  if (error) return <Card className="text-destructive border-destructive">Failed to load: {error}</Card>;

  return (
    <section>
      <div className="page-head">
        <div>
          <h1 className="page-title">Classes</h1>
          <p className="page-sub">
            {classes ? `${classes.length} class${classes.length === 1 ? '' : 'es'}` : 'Loading…'}
          </p>
        </div>
        <Button onClick={() => setEditing('new')}>
          ＋ Add class
        </Button>
      </div>

      {classes && classes.length === 0 && (
        <Card className="text-muted-foreground">
          No classes yet. Add one — HQ will generate every meeting across the term.
        </Card>
      )}

      <div className="grid">
        {classes?.map((c) => (
          <Card key={c.id} className="class-card">
            <div className="class-head">
              <h2 className="class-name">{c.name}</h2>
              <span className={'mode-badge mode-' + c.email_mode}>
                {c.email_mode === 'auto' ? 'AUTO' : 'REVIEW'}
              </span>
            </div>
            <DayPills days={c.days} />
            <div className="class-meta">
              {(c.start_time || c.end_time) && (
                <span>🕑 {fmtTime(c.start_time)}–{fmtTime(c.end_time)}</span>
              )}
              {c.location && <span>📍 {c.location}</span>}
              {c.professor_name && <span>👤 {c.professor_name}</span>}
            </div>
            {c.professor_email && (
              <div className="class-sub">{c.professor_email}</div>
            )}
            {c.term_start && (
              <div className="class-sub">
                Term {c.term_start} → {c.term_end}
              </div>
            )}
            <div className="card-actions">
              <Button variant="ghost" size="sm" onClick={() => setEditing(c)}>
                Edit
              </Button>
            </div>
          </Card>
        ))}
      </div>

      {editing && (
        <Modal
          title={editing === 'new' ? 'Add class' : 'Edit class'}
          onClose={close}
          wide
        >
          <ClassForm
            cls={editing === 'new' ? null : editing}
            onSaved={saved}
            onDeleted={saved}
            onClose={close}
          />
        </Modal>
      )}
    </section>
  );
}
