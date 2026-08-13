// Is HQ's AI turned on? ("lite mode" is the answer being no.)
//
// The server owns the truth — `[agent] enabled` in config/os.toml, reported as
// `agent` by GET /api/os/health. This module is the client's one cached read of
// it, so the four or five places that need to hide an agent surface don't each
// fire their own request on every mount.
//
// Sibling of lib/devtabs.js: same job (a flag the shell reacts to), different
// source — devtabs is a local preference in localStorage, this is server state.
'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

let cached = null;    // resolved boolean, or null before the first answer
let inflight = null;  // shared promise, so N mounts cost one request

/**
 * Resolve the flag, hitting /os/health at most once per page load.
 *
 * A failed request resolves TRUE on purpose: the agent surfaces are the
 * expensive thing to hide wrongly (a full install would look broken), and a
 * health endpoint that can't be reached means something else is already wrong.
 * The failure isn't cached, so the next caller retries.
 */
export function fetchAgentEnabled() {
  if (cached !== null) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api
      .get('/os/health')
      .then((h) => { cached = h?.agent !== false; return cached; })
      .catch(() => { inflight = null; return true; });
  }
  return inflight;
}

/**
 * The flag as React state.
 *
 * Starts TRUE rather than reading storage during useState init — this runs
 * during Next's server render too, where there is no window, and a value that
 * disagrees with the client breaks hydration (the same hazard the sidebar's
 * nav-open set hit). On a lite install that costs one frame of an agent link
 * before the health answer lands; every client-side navigation after that is
 * instant, because the module-level cache outlives the component.
 */
export function useAgentEnabled() {
  const [on, setOn] = useState(cached === null ? true : cached);
  useEffect(() => {
    let live = true;
    fetchAgentEnabled().then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, []);
  return on;
}
