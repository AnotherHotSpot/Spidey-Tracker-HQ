// Rich-text sanitizer for résumé prose.
//
// Every `description`/`content` field in a résumé is an HTML string rendered
// through innerHTML, and it arrives from three places we do NOT control:
//   1. the LLM that structures an imported PDF/DOCX,
//   2. a rxresu.me JSON file the user downloaded from the internet,
//   3. clipboard paste into the on-sheet editor.
// This runs in an ELECTRON RENDERER, so a surviving <script> or an onerror=
// attribute is code execution against the user's machine, not a defaced page.
// Upstream Reactive Resume trusts its own TipTap editor and skips this; we have
// a file-import path and cannot.
//
// Deliberately hand-rolled: the alternative (isomorphic-dompurify) drags jsdom
// into a local-first app for one function. This file is pure — no imports, no
// node builtins — so the server (inside the zod schema) and the client (before
// innerHTML) run the SAME code. Sanitize in both places: the schema covers the
// agent and import lanes, the client covers paste.

// The tags a résumé bullet legitimately needs. Everything else is unwrapped
// (children kept, tag dropped) rather than deleted, so sanitizing never
// silently eats the user's words.
const ALLOWED = new Set(['p', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 's', 'a', 'h3', 'span']);

// Tags whose CONTENT is dropped too — unwrapping <script> would paste the code
// in as visible text, which is worse than useless.
const VOID_CONTENT = /<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi;

// Self-closing tags that never have a closing partner.
const SELF_CLOSING = new Set(['br']);

const SAFE_HREF = /^(https?:\/\/|mailto:|tel:)/i;

const escapeText = (s) => s.replace(/&(?![a-zA-Z#][a-zA-Z0-9]{0,7};)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Pull a quoted (or bare) attribute value out of a raw tag's attribute blob. */
function attr(raw, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(raw);
  if (!m) return null;
  return (m[2] ?? m[3] ?? m[4] ?? '').trim();
}

/**
 * HTML → safe HTML. Unknown tags are unwrapped, all attributes are dropped
 * except `href` on <a> (and only http/https/mailto/tel), and text between tags
 * is escaped so a stray `<` can't reopen the parser.
 */
export function sanitizeHtml(input) {
  if (typeof input !== 'string' || !input) return '';

  // Strip comments, CDATA and dangerous elements (tag AND content) first, so
  // their innards never reach the tag walker.
  let src = input.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, '');
  // Repeat: nesting like <scr<script>ipt> only collapses into a real tag after
  // the inner one is removed. Bounded so a pathological input can't spin.
  for (let i = 0; i < 5; i += 1) {
    const next = src.replace(VOID_CONTENT, '');
    if (next === src) break;
    src = next;
  }
  // An unclosed <script ...> has no partner for the pair regex above; kill the
  // opening tag and everything after it rather than letting it through.
  src = src.replace(/<(script|style|iframe|object|embed|svg|math)\b[\s\S]*$/i, '');

  const out = [];
  // Stack of {src, out}: the tag the INPUT opened vs. the tag we EMITTED for it.
  // They differ when an <a> with an unsafe href is downgraded to <span> — the
  // matching </a> still has to close that span, or the span runs to the end of
  // the document and swallows every sibling after it.
  const open = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
  let last = 0;
  let m;

  while ((m = tagRe.exec(src)) !== null) {
    out.push(escapeText(src.slice(last, m.index)));
    last = tagRe.lastIndex;

    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const rawAttrs = m[3] || '';

    if (!ALLOWED.has(tag)) continue;           // unwrap: keep children, drop tag

    if (SELF_CLOSING.has(tag)) { out.push(`<${tag}>`); continue; }

    if (closing) {
      // Only close a tag we actually opened, else a stray </p> breaks the tree.
      // Match on the SOURCE name; emit the tag we actually wrote.
      const at = open.map((e) => e.src).lastIndexOf(tag);
      if (at === -1) continue;
      while (open.length > at) out.push(`</${open.pop().out}>`);
      continue;
    }

    if (tag === 'a') {
      const href = attr(rawAttrs, 'href');
      // A link we can't vouch for becomes a <span> — the text survives, the
      // navigation doesn't. `javascript:`, `data:` and protocol-relative all
      // fail SAFE_HREF.
      if (href && SAFE_HREF.test(href)) {
        out.push(`<a href="${href.replace(/"/g, '&quot;')}" target="_blank" rel="noreferrer noopener nofollow">`);
        open.push({ src: 'a', out: 'a' });
      } else {
        out.push('<span>');
        open.push({ src: 'a', out: 'span' });
      }
      continue;
    }

    out.push(`<${tag}>`);                       // every other allowed tag: no attributes at all
    open.push({ src: tag, out: tag });
  }
  out.push(escapeText(src.slice(last)));
  while (open.length) out.push(`</${open.pop().out}>`);

  return out.join('');
}

/** True for content that renders as nothing — TipTap's empty doc included. */
export function isEmptyHtml(html) {
  if (typeof html !== 'string') return true;
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim().length === 0;
}

/** A legacy HQ `bullets: string[]` becomes the <ul> the v5 schema expects. */
export function bulletsToHtml(bullets) {
  const items = (Array.isArray(bullets) ? bullets : [])
    .map((b) => String(b ?? '').trim())
    .filter(Boolean);
  if (!items.length) return '';
  return `<ul>${items.map((b) => `<li>${escapeText(b)}</li>`).join('')}</ul>`;
}

/** Inverse of bulletsToHtml, for the agent tools and plain-text export. */
export function htmlToBullets(html) {
  if (typeof html !== 'string' || !html) return [];
  const items = [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => htmlToText(m[1]));
  if (items.length) return items.filter(Boolean);
  const text = htmlToText(html);
  return text ? [text] : [];
}

/** HTML → readable plain text. Block tags become newlines, entities decode. */
export function htmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  return html
    .replace(/<(br|\/p|\/li|\/ul|\/ol|\/h3)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Plain text (possibly multi-line) → simple paragraph HTML. */
export function textToHtml(text) {
  const src = String(text ?? '').trim();
  if (!src) return '';
  return src
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeText(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}
