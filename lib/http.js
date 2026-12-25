// Route-handler helpers. The Express routers were pure
// (params, body, query) -> JSON functions wearing a framework costume; these
// keep the ported handlers just as thin.
import { maskJson } from '@/backend/os/content-mask';
import { contentActive } from '@/backend/os/protocols';

// Express's res.json() sends `application/json; charset=utf-8`; Response.json()
// sends a bare `application/json`. No client depends on the difference (fetch
// ignores the charset — JSON is UTF-8 by definition per RFC 8259), but every
// one of the 131 endpoints would report it, and a gate that cries wolf on 131
// known-harmless diffs is a gate nobody reads. Matching Express exactly keeps
// any future divergence signal instead of noise.
// no-store: a browser, HQ's own window too, otherwise keeps every answer on disk.
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function send(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { ...JSON_HEADERS, ...init.headers },
  });
}

/**
 * A life-data JSON response.
 *
 * Masking is the DEFAULT and is applied here rather than at each call site,
 * because forgetting it is a silent data leak: the whole point of Content
 * Protocol is that a screen share shows fake data, and a handler that quietly
 * skipped the mask would show the user's real names and amounts while they
 * believed otherwise. Failing safe means masking unless told not to.
 *
 * The /api/os control plane is the one exemption — use jsonControlPlane().
 *
 * (Replaces the res.json wrapper in content-mask.js:182-198. The 409 refusal of
 * writes-while-masked lives in middleware.js, because by the time a handler
 * calls json() it has already touched the database.)
 */
export function json(data, init) {
  if (!contentActive()) return send(data, init);
  try {
    return send(maskJson(data, 'hq'), init);
  } catch {
    return send(data, init); // never fail a response over masking
  }
}

/**
 * A control-plane JSON response — NEVER masked.
 *
 * Only for /api/os/*: it carries agent/config/protocol state the UI needs to
 * stay truthful, and it is how Content Protocol gets turned back OFF. Masking
 * it would strand the user in a masked app. (content-mask.js:173-175.)
 */
export function jsonControlPlane(data, init) {
  return send(data, init);
}

/** An error response: err('not found', 404) -> { error: 'not found' }. */
export function err(message, status = 400) {
  return send({ error: message }, { status });
}

/** 204, for deletes. */
export const noContent = () => new Response(null, { status: 204 });

/** Query params as a plain object: q(req).month */
export const q = (req) => Object.fromEntries(new URL(req.url).searchParams);

/** Parse a JSON body, tolerating an empty one (Express's json() gave {}). */
export async function body(req) {
  try {
    return (await req.json()) ?? {};
  } catch {
    return {};
  }
}
