// Markdown note parsing for the vault index: YAML frontmatter, [[wikilinks]],
// #tags, and heading-based chunking. Pure functions — unit-tested.
import { createHash } from 'node:crypto';
import matter from 'gray-matter';

export const sha1 = (s) => createHash('sha1').update(s).digest('hex');

const MAX_CHUNK_CHARS = 1600;

export function parseNote(raw, path) {
  let fm = {};
  let body = raw;
  try {
    const parsed = matter(raw);
    fm = parsed.data ?? {};
    body = parsed.content ?? raw;
  } catch {
    // Broken YAML: index the whole file as body, keep frontmatter empty.
  }

  const basename = path.split('/').pop().replace(/\.md$/i, '');
  const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : basename;

  // [[target]] / [[target|alias]] / [[target#heading]] — capture the target.
  const links = new Set();
  for (const m of body.matchAll(/\[\[([^\]|#\n]+)(?:[#|][^\]]*)?\]\]/g)) {
    const target = m[1].trim();
    if (target) links.add(target);
  }

  // tags: frontmatter (string | array) + inline #tag (not headings, not in code)
  const tags = new Set();
  const fmTags = Array.isArray(fm.tags) ? fm.tags : typeof fm.tags === 'string' ? fm.tags.split(/[, ]+/) : [];
  for (const t of fmTags) if (t) tags.add(String(t).replace(/^#/, ''));
  const noCode = body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
  for (const m of noCode.matchAll(/(?:^|[^\w#])#([\w/-]+)/g)) {
    if (!/^\d+$/.test(m[1])) tags.add(m[1]);
  }

  return { title, frontmatter: fm, body, links: [...links], tags: [...tags] };
}

/**
 * Chunk a note body by headings for embedding. Each chunk carries its heading
 * trail; oversized sections split on paragraph boundaries. The title is
 * prepended to the embedded text so vectors carry note identity.
 */
export function chunkNote(body, title) {
  const lines = body.split('\n');
  const sections = [];
  let current = { heading: null, text: [] };
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.+)/);
    if (h) {
      if (current.text.join('\n').trim()) sections.push(current);
      current = { heading: h[2].trim(), text: [] };
    } else {
      current.text.push(line);
    }
  }
  if (current.text.join('\n').trim()) sections.push(current);
  if (!sections.length) return [];

  const chunks = [];
  for (const s of sections) {
    const full = s.text.join('\n').trim();
    const parts = [];
    if (full.length <= MAX_CHUNK_CHARS) {
      parts.push(full);
    } else {
      let buf = '';
      for (const para of full.split(/\n\s*\n/)) {
        if (buf && buf.length + para.length > MAX_CHUNK_CHARS) { parts.push(buf.trim()); buf = ''; }
        buf += para + '\n\n';
      }
      if (buf.trim()) parts.push(buf.trim());
    }
    for (const text of parts) {
      if (!text) continue;
      const labeled = `${title}${s.heading ? ' — ' + s.heading : ''}\n${text}`;
      chunks.push({ heading: s.heading, text: labeled, hash: sha1(labeled) });
    }
  }
  return chunks.map((c, i) => ({ ...c, seq: i }));
}
