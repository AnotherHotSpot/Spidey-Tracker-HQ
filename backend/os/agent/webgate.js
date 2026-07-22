// Web-access gate for the agent's WebSearch/WebFetch built-ins (WS2).
// Pure decision logic so it's unit-testable; the kernel owns the per-turn
// counter and wires this into canUseTool. Web tools are NEVER put in
// allowedTools — that would bypass this gate entirely (the known SDK gotcha).

/** Hostname of a fetch URL, lowercased; null if unparseable. */
export function urlHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when host equals domain or is a subdomain of it. */
function matches(host, domain) {
  const d = String(domain || '').toLowerCase().replace(/^\*?\.?/, '');
  return host === d || host.endsWith('.' + d);
}

/**
 * Decide one WebSearch/WebFetch call.
 * @param {object} p
 * @param {string} p.name  'WebSearch' | 'WebFetch'
 * @param {object} p.input tool input (WebFetch has .url)
 * @param {object} p.web   config: { enabled, max_uses_per_turn, allow_domains, block_domains }
 * @param {number} p.used  web uses already spent this turn
 * @returns {{ allow: boolean, reason?: string }}
 */
export function decideWebUse({ name, input, web, used }) {
  if (!web?.enabled) {
    return { allow: false, reason: 'Web access is disabled ([agent.web] enabled = false in config/os.toml).' };
  }
  const cap = web.max_uses_per_turn ?? 6;
  if (used >= cap) {
    return { allow: false, reason: `Web-use cap reached for this turn (${cap}). Answer with what you have.` };
  }
  if (name === 'WebFetch') {
    const host = urlHost(input?.url);
    if (!host) return { allow: false, reason: 'WebFetch URL is missing or malformed.' };
    if ((web.block_domains || []).some((d) => matches(host, d))) {
      return { allow: false, reason: `${host} is on the block list.` };
    }
    const allow = web.allow_domains || [];
    if (allow.length && !allow.some((d) => matches(host, d))) {
      return { allow: false, reason: `${host} is not on the allow list.` };
    }
  }
  return { allow: true };
}
