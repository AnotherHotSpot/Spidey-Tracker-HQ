// Thin fetch wrapper. Always same-origin — server.js owns port 8787 and mounts
// Next in dev and prod alike, so /api needs no proxy.
async function request(pathname, options = {}) {
  const res = await fetch(`/api${pathname}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    // 423 Locked: the lock engaged while this tab was open (almost always the
    // idle timer). Announce it so LockScreen can raise the overlay immediately
    // instead of the page quietly filling with failed requests. Fired here, at
    // the one chokepoint every API call already passes through, so no caller
    // has to remember to handle it.
    if (res.status === 423 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('hq:locked'));
    }
    const detail = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText} ${detail}`.trim());
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  // opts may carry { signal } so callers can cancel in-flight requests
  // (search-as-you-type: a slow earlier response must not clobber a newer one).
  get: (p, opts) => request(p, opts),
  post: (p, body) => request(p, { method: 'POST', body: JSON.stringify(body) }),
  put: (p, body) => request(p, { method: 'PUT', body: JSON.stringify(body) }),
  patch: (p, body) => request(p, { method: 'PATCH', body: JSON.stringify(body) }),
  del: (p) => request(p, { method: 'DELETE' }),
};

/** True for the abort thrown when a caller cancels via AbortController. */
export const isAbort = (e) => e?.name === 'AbortError';
