'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { applyOps, getPath } from '@/lib/resume/paths';

// The one place a résumé edit goes.
//
// Every field on the sheet, every button in the builder, and (via the API) every
// voice command funnels into `run(ops)` → POST /api/resume/:id/ops. The server
// applies those ops against the row as it is right now, so an edit built from
// slightly stale client state still lands correctly — which matters here more
// than usual, because fields commit on BLUR and Spidey edits the same document
// unprompted.
//
// Writes are SERIALISED through a promise chain. Two ops racing would be applied
// by the server in arrival order but could come back out of order, and the later
// response — carrying the earlier state — would win in React. One at a time
// removes the whole class of problem; a résumé edit is a keystroke-scale event,
// not a hot loop.

const Ctx = createContext(null);

export const useDoc = () => {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useDoc must be used inside <DocProvider>');
  return ctx;
};

/** Read a document value by path, for components that only need one field. */
export const useField = (path) => useDoc().read(path);

export function DocProvider({ resume, onResume, readOnly = false, children }) {
  const [doc, setDoc] = useState(resume?.data ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const id = resume?.id;
  const queue = useRef(Promise.resolve());
  const docRef = useRef(doc);
  docRef.current = doc;

  // Adopt server state whenever the parent hands us a different document —
  // switching versions, an import landing, or the WS listener refetching after
  // a voice edit.
  useEffect(() => { setDoc(resume?.data ?? null); }, [resume]);

  const run = useCallback((ops) => {
    if (!id || readOnly || !ops?.length) return Promise.resolve(null);

    // Optimistic apply so the sheet reflows immediately. If the server rejects,
    // its response (or a refetch) puts the truth back.
    try {
      setDoc(applyOps(docRef.current, ops));
    } catch {
      /* A path the client can't resolve will fail server-side too; let it. */
    }

    queue.current = queue.current.then(async () => {
      setBusy(true);
      setError(null);
      try {
        const next = await api.post(`/resume/${id}/ops`, { ops });
        setDoc(next.data);
        onResume?.(next);
        return next;
      } catch (e) {
        setError(e.message);
        // Never leave the sheet showing an edit that didn't persist.
        try {
          const fresh = await api.get(`/resume/${id}`);
          setDoc(fresh.data);
          onResume?.(fresh);
        } catch { /* offline; the optimistic state is all we have */ }
        return null;
      } finally {
        setBusy(false);
      }
    });
    return queue.current;
  }, [id, readOnly, onResume]);

  const value = useMemo(() => ({
    doc,
    id,
    readOnly,
    busy,
    error,
    clearError: () => setError(null),
    read: (path) => (doc ? getPath(doc, path) : undefined),
    /** Set one field. The overwhelmingly common case. */
    commit: (path, v) => run([{ op: 'set', path, value: v }]),
    run,
  }), [doc, id, readOnly, busy, error, run]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
